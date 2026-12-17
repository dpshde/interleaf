// Plan-scoped Reading Circles for Selah Vault v2 (/v2/circles*).
// Supports any built-in or custom reading plan with zero friend-graph bloat,
// capability-token invite links, and strict per-user LibraryDO isolation.

import { AUTH_IP_WINDOW_MS, type AuthEnv, bumpRateLimit, clientIp, verifyBearerOrCookie } from "./auth";
import {
  CORS_HEADERS,
  b64uEncode,
  cookieWriteOriginError,
  corsHeadersFor,
  hasReadScope,
  withRequestCors,
} from "./clients";
import { avatarUrlFor, cleanDisplayName } from "./profile-media";
import type { D1DatabaseLike, D1PreparedStatementLike } from "./types";

const PLAN_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PLAN_READINGS = 1500;

export interface ScheduleReadingEntry {
  day?: number;
  date?: string;
  reading: string;
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const parts = value.split("-").map(Number);
  const y = parts[0]!;
  const m = parts[1]!;
  const d = parts[2]!;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeScheduleReadings(raw: unknown): ScheduleReadingEntry[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_PLAN_READINGS) return null;
  const out: ScheduleReadingEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    if (typeof rec.reading !== "string") return null;
    const reading = rec.reading.trim();
    if (!reading || reading.length > 240) return null;
    const hasDay = rec.day !== undefined && rec.day !== null;
    const hasDate = rec.date !== undefined && rec.date !== null;
    if (!hasDay && !hasDate) return null;
    const entry: ScheduleReadingEntry = { reading };
    if (hasDay) {
      if (typeof rec.day !== "number" || !Number.isInteger(rec.day) || rec.day < 1 || rec.day > 3660) return null;
      entry.day = rec.day;
    }
    if (hasDate) {
      if (!isValidIsoDate(rec.date)) return null;
      entry.date = rec.date;
    }
    out.push(entry);
  }
  return out;
}

function cmpTsId(aTs: number, aId: string, bTs: number, bId: string): number {
  if (aTs !== bTs) return aTs > bTs ? 1 : -1;
  if (aId === bId) return 0;
  return aId > bId ? 1 : -1;
}

export const MAX_CIRCLE_MEMBERS = 32;
export const MAX_CIRCLES_PER_USER = 20;
export const MAX_CIRCLE_PLAN_JSON_BYTES = 200 * 1024;
export const MAX_INITIAL_DATES = 1500;
export const CIRCLE_INVITE_PREVIEW_PER_IP_MAX = 120;
export const CIRCLE_MUTATION_PER_IP_MAX = 120;

const CIRCLE_ID_RE = /^rc_[A-Za-z0-9_-]{16}$/;
const INVITE_CODE_RE = /^[A-Za-z0-9_-]{16,32}$/;

export interface CircleCustomPlan {
  id: string;
  name: string;
  description?: string;
  readings: ScheduleReadingEntry[];
}

export interface CircleMemberSnapshot {
  userId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  nudgeContact: string | null;
  role: "owner" | "member";
  joinedAt: number;
  isMe: boolean;
}

export interface CircleSnapshot {
  id: string;
  planId: string;
  planName: string;
  plan: CircleCustomPlan | null;
  startDate: string;
  inviteCode: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  myRole: "owner" | "member";
  myDisplayName: string;
  members: CircleMemberSnapshot[];
  checksByDate: Record<string, string[]>;
}

export interface CircleInvitePreview {
  id: string;
  planId: string;
  planName: string;
  plan: CircleCustomPlan | null;
  startDate: string;
  creatorName: string;
  creatorHandle: string | null;
  creatorAvatarUrl: string | null;
  memberCount: number;
  maxMembers: number;
  alreadyMember: boolean;
}

interface CircleRow {
  id: string;
  plan_id: string;
  plan_name: string;
  plan_json: string | null;
  start_date: string;
  invite_code: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

interface MemberRow {
  circle_id: string;
  user_id: string;
  display_name: string;
  handle?: string | null;
  avatar_updated_at?: number | null;
  nudge_contact?: string | null;
  role: string;
  joined_at: number;
}

interface CheckRow {
  circle_id: string;
  user_id: string;
  date: string;
}

function json(body: unknown, status = 200, request?: Request): Response {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "content-type": "application/json", "cache-control": "no-store" },
  });
  return request ? withRequestCors(res, request) : res;
}

function hasScheduleWriteScope(scopes: readonly string[]): boolean {
  return scopes.includes("*") || scopes.includes("schedules:write");
}

function newCircleId(): string {
  return `rc_${b64uEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
}

function newInviteCode(): string {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
}

function cleanPlanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  return cleaned && cleaned.length <= 120 ? cleaned : null;
}

const CIRCLE_COLS = "id, plan_id, plan_name, plan_json, start_date, invite_code, created_by, created_at, updated_at";
const MEMBER_JOIN_SELECT = `SELECT m.circle_id, m.user_id, m.display_name,
  CASE WHEN p.is_public = 1 THEN p.handle ELSE NULL END AS handle,
  CASE WHEN p.is_public = 1 THEN a.updated_at ELSE NULL END AS avatar_updated_at,
  u.nudge_contact AS nudge_contact, m.role, m.joined_at
 FROM reading_circle_members m
 LEFT JOIN user_profiles p ON p.user_id = m.user_id
 LEFT JOIN user_profile_avatars a ON a.user_id = m.user_id
 LEFT JOIN users u ON u.id = m.user_id`;

function parseCustomPlan(
  raw: unknown,
  expectedPlanId: string,
): { plan: CircleCustomPlan; jsonText: string } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "plan must be an object" };
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && PLAN_ID_RE.test(rec.id) ? rec.id : expectedPlanId;
  if (id !== expectedPlanId) {
    return { error: "plan.id must match planId" };
  }
  const name = cleanPlanName(rec.name);
  if (!name) return { error: "plan.name must be 1..120 characters" };
  let description: string | undefined;
  if (rec.description !== undefined && rec.description !== null) {
    if (typeof rec.description !== "string" || rec.description.length > 500) {
      return { error: "plan.description must be <=500 characters" };
    }
    const trimmed = rec.description.trim();
    if (trimmed) description = trimmed;
  }
  const readings = normalizeScheduleReadings(rec.readings);
  if (!readings) {
    return { error: "plan.readings must contain 1..1500 valid reading entries" };
  }
  const plan: CircleCustomPlan = {
    id,
    name,
    ...(description ? { description } : {}),
    readings,
  };
  const jsonText = JSON.stringify(plan);
  if (new TextEncoder().encode(jsonText).byteLength > MAX_CIRCLE_PLAN_JSON_BYTES) {
    return { error: "custom plan exceeds size limit" };
  }
  return { plan, jsonText };
}

function parseStoredCustomPlan(raw: string | null): CircleCustomPlan | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CircleCustomPlan;
    if (!parsed || typeof parsed.id !== "string" || !Array.isArray(parsed.readings)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeDateList(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_INITIAL_DATES) return null;
  const out = new Set<string>();
  for (const item of raw) {
    if (!isValidIsoDate(item)) return null;
    out.add(item);
  }
  return [...out].sort();
}

function buildSnapshot(
  circle: CircleRow,
  members: MemberRow[],
  checks: CheckRow[],
  viewerUserId: string,
): CircleSnapshot {
  const memberSnapshots: CircleMemberSnapshot[] = members
    .slice()
    .sort(
      (a, b) =>
        a.joined_at - b.joined_at ||
        (a.role === "owner" ? 0 : 1) - (b.role === "owner" ? 0 : 1) ||
        a.display_name.localeCompare(b.display_name) ||
        a.user_id.localeCompare(b.user_id),
    )
    .map((m) => ({
      userId: m.user_id,
      displayName: m.display_name,
      handle: m.handle ?? null,
      avatarUrl: avatarUrlFor(m.handle, m.avatar_updated_at),
      nudgeContact: m.nudge_contact ?? null,
      role: m.role === "owner" ? "owner" : "member",
      joinedAt: m.joined_at,
      isMe: m.user_id === viewerUserId,
    }));

  const me = memberSnapshots.find((m) => m.isMe);
  const checksByDate: Record<string, string[]> = {};
  for (const row of checks) {
    const bucket = checksByDate[row.date];
    if (bucket) bucket.push(row.user_id);
    else checksByDate[row.date] = [row.user_id];
  }

  return {
    id: circle.id,
    planId: circle.plan_id,
    planName: circle.plan_name,
    plan: parseStoredCustomPlan(circle.plan_json),
    startDate: circle.start_date,
    inviteCode: circle.invite_code,
    createdBy: circle.created_by,
    createdAt: circle.created_at,
    updatedAt: circle.updated_at,
    myRole: me?.role ?? "member",
    myDisplayName: me?.displayName ?? "",
    members: memberSnapshots,
    checksByDate,
  };
}

async function loadCircleSnapshot(
  db: D1DatabaseLike,
  circleId: string,
  viewerUserId: string,
): Promise<CircleSnapshot | null> {
  const circle = await db
    .prepare(`SELECT ${CIRCLE_COLS} FROM reading_circles WHERE id = ?`)
    .bind(circleId)
    .first<CircleRow>();
  if (!circle) return null;

  const [membersRes, checksRes] = await Promise.all([
    db
      .prepare(`${MEMBER_JOIN_SELECT} WHERE m.circle_id = ? ORDER BY m.joined_at ASC, m.user_id ASC`)
      .bind(circleId)
      .all<MemberRow>(),
    db
      .prepare("SELECT circle_id, user_id, date FROM reading_circle_checks WHERE circle_id = ? ORDER BY date ASC, user_id ASC")
      .bind(circleId)
      .all<CheckRow>(),
  ]);

  const members = membersRes.results ?? [];
  if (!members.some((m) => m.user_id === viewerUserId)) return null;
  return buildSnapshot(circle, members, checksRes.results ?? [], viewerUserId);
}

async function listUserCircles(db: D1DatabaseLike, userId: string): Promise<CircleSnapshot[]> {
  const circlesRes = await db
    .prepare(
      `SELECT c.id, c.plan_id, c.plan_name, c.plan_json, c.start_date, c.invite_code, c.created_by, c.created_at, c.updated_at
       FROM reading_circles c INNER JOIN reading_circle_members m ON m.circle_id = c.id
       WHERE m.user_id = ? ORDER BY c.updated_at DESC, c.created_at DESC`,
    )
    .bind(userId)
    .all<CircleRow>();
  const circles = circlesRes.results ?? [];
  if (circles.length === 0) return [];

  const placeholders = circles.map(() => "?").join(",");
  const ids = circles.map((c) => c.id);
  const [membersRes, checksRes] = await Promise.all([
    db
      .prepare(`${MEMBER_JOIN_SELECT} WHERE m.circle_id IN (${placeholders}) ORDER BY m.joined_at ASC, m.user_id ASC`)
      .bind(...ids)
      .all<MemberRow>(),
    db
      .prepare(`SELECT circle_id, user_id, date FROM reading_circle_checks WHERE circle_id IN (${placeholders}) ORDER BY date ASC, user_id ASC`)
      .bind(...ids)
      .all<CheckRow>(),
  ]);

  const membersByCircle = new Map<string, MemberRow[]>();
  for (const row of membersRes.results ?? []) {
    const list = membersByCircle.get(row.circle_id);
    if (list) list.push(row);
    else membersByCircle.set(row.circle_id, [row]);
  }
  const checksByCircle = new Map<string, CheckRow[]>();
  for (const row of checksRes.results ?? []) {
    const list = checksByCircle.get(row.circle_id);
    if (list) list.push(row);
    else checksByCircle.set(row.circle_id, [row]);
  }

  return circles.map((c) =>
    buildSnapshot(c, membersByCircle.get(c.id) ?? [], checksByCircle.get(c.id) ?? [], userId),
  );
}

async function insertInitialChecks(
  db: D1DatabaseLike,
  circleId: string,
  userId: string,
  dates: readonly string[],
  nowMs: number,
): Promise<void> {
  if (dates.length === 0) return;
  const CHUNK = 80;
  for (let i = 0; i < dates.length; i += CHUNK) {
    const slice = dates.slice(i, i + CHUNK);
    await db.batch(
      slice.map((date) =>
        db
          .prepare("INSERT OR IGNORE INTO reading_circle_checks (circle_id, user_id, date, checked_at) VALUES (?, ?, ?, ?)")
          .bind(circleId, userId, date, nowMs),
      ),
    );
  }
}

async function removeMemberAndReconcile(db: D1DatabaseLike, circleId: string, userId: string, nowMs: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM reading_circle_checks WHERE circle_id = ? AND user_id = ?").bind(circleId, userId),
    db.prepare("DELETE FROM reading_circle_members WHERE circle_id = ? AND user_id = ?").bind(circleId, userId),
  ]);

  const remaining = await db
    .prepare(
      "SELECT user_id, role FROM reading_circle_members WHERE circle_id = ? ORDER BY joined_at ASC, user_id ASC",
    )
    .bind(circleId)
    .all<{ user_id: string; role: string }>();
  const rows = remaining.results ?? [];
  if (rows.length === 0) {
    await db.batch([
      db.prepare("DELETE FROM reading_circle_checks WHERE circle_id = ?").bind(circleId),
      db.prepare("DELETE FROM reading_circles WHERE id = ?").bind(circleId),
    ]);
    return;
  }
  if (!rows.some((r) => r.role === "owner")) {
    await db
      .prepare("UPDATE reading_circle_members SET role = 'owner' WHERE circle_id = ? AND user_id = ?")
      .bind(circleId, rows[0]!.user_id)
      .run();
    await db
      .prepare("UPDATE reading_circles SET created_by = ?, updated_at = ? WHERE id = ?")
      .bind(rows[0]!.user_id, nowMs, circleId)
      .run();
  }
}

/**
 * Mirrors accepted `schedule.day.set` and `schedule.progress.cleared` Vault v2
 * events into D1 `reading_circle_checks` for every circle the user belongs to
 * on the matching `plan_id`. Guarantees checkoffs from Home (`/`), the Reader
 * ("Mark read"), offline outbox flushes, and native iOS stay in sync with
 * Reading Circles without requiring a separate client-side PUT.
 */
export async function syncCircleChecksFromEvents(
  db: D1DatabaseLike,
  userId: string,
  rawEvents: readonly unknown[],
  nowMs: number,
): Promise<void> {
  type SchedOp =
    | { kind: "day"; planId: string; date: string; done: boolean; ts: number; id: string }
    | { kind: "clear"; planId: string; ts: number; id: string };

  const ops: SchedOp[] = [];
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const ev = raw as Record<string, unknown>;
    const kind = ev.kind;
    if (kind !== "schedule.day.set" && kind !== "schedule.progress.cleared") continue;
    const data = ev.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const d = data as Record<string, unknown>;
    const planId = typeof d.planId === "string" ? d.planId : "";
    if (!PLAN_ID_RE.test(planId)) continue;
    const ts = typeof ev.ts === "number" && Number.isFinite(ev.ts) ? ev.ts : nowMs;
    const id = typeof ev.id === "string" ? ev.id : "";
    if (kind === "schedule.progress.cleared") {
      ops.push({ kind: "clear", planId, ts, id });
    } else if (isValidIsoDate(d.date) && typeof d.done === "boolean") {
      ops.push({ kind: "day", planId, date: d.date, done: d.done, ts, id });
    }
  }
  if (ops.length === 0) return;

  ops.sort((a, b) => cmpTsId(a.ts, a.id, b.ts, b.id));

  const deltasByPlan = new Map<string, { cleared: boolean; dates: Map<string, boolean> }>();
  for (const op of ops) {
    let delta = deltasByPlan.get(op.planId);
    if (!delta) {
      delta = { cleared: false, dates: new Map() };
      deltasByPlan.set(op.planId, delta);
    }
    if (op.kind === "clear") {
      delta.cleared = true;
      delta.dates.clear();
    } else {
      delta.dates.set(op.date, op.done);
    }
  }

  const planIds = [...deltasByPlan.keys()];
  const placeholders = planIds.map(() => "?").join(",");
  const circlesRes = await db
    .prepare(
      `SELECT c.id, c.plan_id
       FROM reading_circles c
       INNER JOIN reading_circle_members m ON m.circle_id = c.id
       WHERE m.user_id = ? AND c.plan_id IN (${placeholders})`,
    )
    .bind(userId, ...planIds)
    .all<{ id: string; plan_id: string }>();
  const matchedCircles = circlesRes.results ?? [];
  if (matchedCircles.length === 0) return;

  const statements: D1PreparedStatementLike[] = [];
  for (const circle of matchedCircles) {
    const delta = deltasByPlan.get(circle.plan_id);
    if (!delta) continue;
    if (delta.cleared) {
      statements.push(
        db.prepare("DELETE FROM reading_circle_checks WHERE circle_id = ? AND user_id = ?").bind(circle.id, userId),
      );
    }
    for (const [date, done] of delta.dates) {
      if (done) {
        statements.push(
          db
            .prepare(
              "INSERT OR REPLACE INTO reading_circle_checks (circle_id, user_id, date, checked_at) VALUES (?, ?, ?, ?)",
            )
            .bind(circle.id, userId, date, nowMs),
        );
      } else if (!delta.cleared) {
        statements.push(
          db
            .prepare("DELETE FROM reading_circle_checks WHERE circle_id = ? AND user_id = ? AND date = ?")
            .bind(circle.id, userId, date),
        );
      }
    }
    statements.push(
      db.prepare("UPDATE reading_circles SET updated_at = ? WHERE id = ?").bind(nowMs, circle.id),
    );
  }

  const CHUNK = 80;
  for (let i = 0; i < statements.length; i += CHUNK) {
    await db.batch(statements.slice(i, i + CHUNK));
  }
}

/** Called from DELETE /v2/library so full account erasure cleanly removes Reading Circle memberships and checks. */
export async function eraseUserCircles(db: D1DatabaseLike, userId: string, nowMs: number): Promise<void> {
  const joined = await db
    .prepare("SELECT circle_id FROM reading_circle_members WHERE user_id = ?")
    .bind(userId)
    .all<{ circle_id: string }>();
  for (const row of joined.results ?? []) {
    await removeMemberAndReconcile(db, row.circle_id, userId, nowMs);
  }
  await db.prepare("DELETE FROM reading_circle_checks WHERE user_id = ?").bind(userId).run();
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function getMemberRole(db: D1DatabaseLike, circleId: string, userId: string): Promise<string | null> {
  if (!CIRCLE_ID_RE.test(circleId)) return null;
  const row = await db
    .prepare("SELECT role FROM reading_circle_members WHERE circle_id = ? AND user_id = ?")
    .bind(circleId, userId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

export async function handleCircles(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/v2/circles" && !path.startsWith("/v2/circles/")) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }

  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403, request);

  const nowMs = env.now ? env.now() : Date.now();
  const method = request.method;

  // 1. Public-by-capability invite preview: GET /v2/circles/invite/:code
  const inviteMatch = /^\/v2\/circles\/invite\/([^/]+)$/.exec(path);
  if (inviteMatch && method === "GET") {
    const ip = clientIp(request);
    if (ip) {
      const limit = await bumpRateLimit(
        env.DB,
        `circle_preview_ip:${ip}`,
        CIRCLE_INVITE_PREVIEW_PER_IP_MAX,
        AUTH_IP_WINDOW_MS,
        nowMs,
      );
      if (!limit.ok) return json({ error: "Too many requests" }, 429, request);
    }

    const code = decodeURIComponent(inviteMatch[1]!);
    if (!INVITE_CODE_RE.test(code)) return json({ error: "Invite not found" }, 404, request);

    const circle = await env.DB
      .prepare(
        "SELECT id, plan_id, plan_name, plan_json, start_date, invite_code, created_by, created_at, updated_at FROM reading_circles WHERE invite_code = ?",
      )
      .bind(code)
      .first<CircleRow>();
    if (!circle) return json({ error: "Invite not found" }, 404, request);

    const [membersRes, verified] = await Promise.all([
      env.DB
        .prepare(
          `SELECT m.user_id, m.display_name, m.role,
                  CASE WHEN p.is_public = 1 THEN p.handle ELSE NULL END AS handle,
                  CASE WHEN p.is_public = 1 THEN a.updated_at ELSE NULL END AS avatar_updated_at
           FROM reading_circle_members m
           LEFT JOIN user_profiles p ON p.user_id = m.user_id
           LEFT JOIN user_profile_avatars a ON a.user_id = m.user_id
           WHERE m.circle_id = ?
           ORDER BY m.joined_at ASC`,
        )
        .bind(circle.id)
        .all<{ user_id: string; display_name: string; role: string; handle: string | null; avatar_updated_at: number | null }>(),
      verifyBearerOrCookie(env, request),
    ]);
    const members = membersRes.results ?? [];
    const owner = members.find((m) => m.user_id === circle.created_by) ?? members.find((m) => m.role === "owner") ?? members[0];
    const alreadyMember = verified ? members.some((m) => m.user_id === verified.parsed.userId) : false;

    const preview: CircleInvitePreview = {
      id: circle.id,
      planId: circle.plan_id,
      planName: circle.plan_name,
      plan: parseStoredCustomPlan(circle.plan_json),
      startDate: circle.start_date,
      creatorName: owner?.display_name ?? "A friend",
      creatorHandle: owner?.handle ?? null,
      creatorAvatarUrl: avatarUrlFor(owner?.handle, owner?.avatar_updated_at),
      memberCount: members.length,
      maxMembers: MAX_CIRCLE_MEMBERS,
      alreadyMember,
    };
    return json({ invite: preview }, 200, request);
  }

  // All remaining /v2/circles* endpoints require an authenticated session or OAuth token.
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401, request);
  const userId = verified.parsed.userId;

  // 2. GET /v2/circles and GET /v2/circles/:id — read-scoped circle listing & fetch
  if (method === "GET") {
    if (!hasReadScope(verified.scopes)) return json({ error: "read scope required" }, 403, request);
    if (path === "/v2/circles") {
      const circles = await listUserCircles(env.DB, userId);
      return json({ circles }, 200, request);
    }
    const getMatch = /^\/v2\/circles\/([^/]+)$/.exec(path);
    if (getMatch) {
      const circleId = getMatch[1]!;
      if (!CIRCLE_ID_RE.test(circleId)) return json({ error: "Circle not found" }, 404, request);
      const snapshot = await loadCircleSnapshot(env.DB, circleId, userId);
      if (!snapshot) return json({ error: "Circle not found" }, 404, request);
      return json({ circle: snapshot }, 200, request);
    }
    return json({ error: "not found" }, 404, request);
  }

  // All mutations require `schedules:write` (or owner `*`) scope.
  if (!hasScheduleWriteScope(verified.scopes)) {
    return json({ error: "schedules:write scope required" }, 403, request);
  }

  // 3. POST /v2/circles — create a circle for any built-in or custom reading plan
  if (path === "/v2/circles" && method === "POST") {
    const ip = clientIp(request);
    if (ip) {
      const limit = await bumpRateLimit(env.DB, `circle_mut_ip:${ip}`, CIRCLE_MUTATION_PER_IP_MAX, AUTH_IP_WINDOW_MS, nowMs);
      if (!limit.ok) return json({ error: "Too many requests" }, 429, request);
    }

    const body = await readJsonBody(request);
    if (!body) return json({ error: "invalid JSON" }, 400, request);

    const planId = typeof body.planId === "string" ? body.planId.trim() : "";
    if (!PLAN_ID_RE.test(planId)) return json({ error: "valid planId is required" }, 400, request);
    const planName = cleanPlanName(body.planName);
    if (!planName) return json({ error: "planName must be 1..120 characters" }, 400, request);
    if (!isValidIsoDate(body.startDate)) return json({ error: "startDate must be YYYY-MM-DD" }, 400, request);
    const displayName = cleanDisplayName(body.displayName);
    if (!displayName) return json({ error: "displayName must be 1..40 characters" }, 400, request);

    const initialDates = normalizeDateList(body.initialCompletedDates);
    if (!initialDates) return json({ error: "initialCompletedDates must be valid YYYY-MM-DD strings" }, 400, request);

    let planJson: string | null = null;
    let resolvedPlanName = planName;
    if (body.plan !== undefined && body.plan !== null) {
      const parsedPlan = parseCustomPlan(body.plan, planId);
      if ("error" in parsedPlan) return json({ error: parsedPlan.error }, 400, request);
      planJson = parsedPlan.jsonText;
      resolvedPlanName = parsedPlan.plan.name;
    }

    const countRow = await env.DB
      .prepare("SELECT COUNT(*) AS count FROM reading_circle_members WHERE user_id = ?")
      .bind(userId)
      .first<{ count: number }>();
    if ((countRow?.count ?? 0) >= MAX_CIRCLES_PER_USER) {
      return json({ error: `You can belong to at most ${MAX_CIRCLES_PER_USER} reading circles` }, 409, request);
    }

    const circleId = newCircleId();
    const inviteCode = newInviteCode();
    await env.DB.batch([
      env.DB
        .prepare(
          "INSERT INTO reading_circles (id, plan_id, plan_name, plan_json, start_date, invite_code, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(circleId, planId, resolvedPlanName, planJson, body.startDate, inviteCode, userId, nowMs, nowMs),
      env.DB
        .prepare(
          "INSERT INTO reading_circle_members (circle_id, user_id, display_name, role, joined_at) VALUES (?, ?, ?, 'owner', ?)",
        )
        .bind(circleId, userId, displayName, nowMs),
    ]);
    await insertInitialChecks(env.DB, circleId, userId, initialDates, nowMs);

    const snapshot = await loadCircleSnapshot(env.DB, circleId, userId);
    return json({ circle: snapshot }, 201, request);
  }

  // 4. POST /v2/circles/join — join an existing circle via inviteCode
  if (path === "/v2/circles/join" && method === "POST") {
    const body = await readJsonBody(request);
    if (!body) return json({ error: "invalid JSON" }, 400, request);

    const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode.trim() : "";
    if (!INVITE_CODE_RE.test(inviteCode)) return json({ error: "Invite not found" }, 404, request);
    const displayName = cleanDisplayName(body.displayName);
    if (!displayName) return json({ error: "displayName must be 1..40 characters" }, 400, request);
    const initialDates = normalizeDateList(body.initialCompletedDates);
    if (!initialDates) return json({ error: "initialCompletedDates must be valid YYYY-MM-DD strings" }, 400, request);

    const circle = await env.DB
      .prepare("SELECT id FROM reading_circles WHERE invite_code = ?")
      .bind(inviteCode)
      .first<{ id: string }>();
    if (!circle) return json({ error: "Invite not found" }, 404, request);

    const existingMember = await env.DB
      .prepare("SELECT user_id FROM reading_circle_members WHERE circle_id = ? AND user_id = ?")
      .bind(circle.id, userId)
      .first<{ user_id: string }>();

    if (existingMember) {
      await env.DB
        .prepare("UPDATE reading_circle_members SET display_name = ? WHERE circle_id = ? AND user_id = ?")
        .bind(displayName, circle.id, userId)
        .run();
      await insertInitialChecks(env.DB, circle.id, userId, initialDates, nowMs);
      const snapshot = await loadCircleSnapshot(env.DB, circle.id, userId);
      return json({ circle: snapshot, alreadyMember: true }, 200, request);
    }

    const [memberCountRow, userCountRow] = await Promise.all([
      env.DB
        .prepare("SELECT COUNT(*) AS count FROM reading_circle_members WHERE circle_id = ?")
        .bind(circle.id)
        .first<{ count: number }>(),
      env.DB
        .prepare("SELECT COUNT(*) AS count FROM reading_circle_members WHERE user_id = ?")
        .bind(userId)
        .first<{ count: number }>(),
    ]);
    if ((memberCountRow?.count ?? 0) >= MAX_CIRCLE_MEMBERS) {
      return json({ error: `This reading circle is full (${MAX_CIRCLE_MEMBERS} members max)` }, 409, request);
    }
    if ((userCountRow?.count ?? 0) >= MAX_CIRCLES_PER_USER) {
      return json({ error: `You can belong to at most ${MAX_CIRCLES_PER_USER} reading circles` }, 409, request);
    }

    await env.DB.batch([
      env.DB
        .prepare(
          "INSERT INTO reading_circle_members (circle_id, user_id, display_name, role, joined_at) VALUES (?, ?, ?, 'member', ?)",
        )
        .bind(circle.id, userId, displayName, nowMs),
      env.DB.prepare("UPDATE reading_circles SET updated_at = ? WHERE id = ?").bind(nowMs, circle.id),
    ]);
    await insertInitialChecks(env.DB, circle.id, userId, initialDates, nowMs);

    const snapshot = await loadCircleSnapshot(env.DB, circle.id, userId);
    return json({ circle: snapshot, alreadyMember: false }, 200, request);
  }

  // 5. PUT /v2/circles/:id/check — mark or unmark one or more reading dates
  const checkMatch = /^\/v2\/circles\/([^/]+)\/check$/.exec(path);
  if (checkMatch && method === "PUT") {
    const circleId = checkMatch[1]!;
    if (!(await getMemberRole(env.DB, circleId, userId))) return json({ error: "Circle not found" }, 404, request);

    const body = await readJsonBody(request);
    if (!body) return json({ error: "invalid JSON" }, 400, request);

    if (body.clearMine === true) {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM reading_circle_checks WHERE circle_id = ? AND user_id = ?").bind(circleId, userId),
        env.DB.prepare("UPDATE reading_circles SET updated_at = ? WHERE id = ?").bind(nowMs, circleId),
      ]);
      return json({ ok: true, cleared: true }, 200, request);
    }

    if (typeof body.done !== "boolean") {
      return json({ error: "done boolean and date or dates are required" }, 400, request);
    }

    let dates: string[] = [];
    if (body.dates !== undefined) {
      const parsedDates = normalizeDateList(body.dates);
      if (!parsedDates || parsedDates.length === 0) {
        return json({ error: "dates must be a non-empty array of YYYY-MM-DD strings" }, 400, request);
      }
      dates = parsedDates;
    } else if (isValidIsoDate(body.date)) {
      dates = [body.date];
    } else {
      return json({ error: "date must be YYYY-MM-DD" }, 400, request);
    }

    const CHUNK = 80;
    for (let i = 0; i < dates.length; i += CHUNK) {
      const slice = dates.slice(i, i + CHUNK);
      await env.DB.batch(
        slice.map((date) =>
          body.done
            ? env.DB
                .prepare(
                  "INSERT OR REPLACE INTO reading_circle_checks (circle_id, user_id, date, checked_at) VALUES (?, ?, ?, ?)",
                )
                .bind(circleId, userId, date, nowMs)
            : env.DB
                .prepare("DELETE FROM reading_circle_checks WHERE circle_id = ? AND user_id = ? AND date = ?")
                .bind(circleId, userId, date),
        ),
      );
    }
    await env.DB.prepare("UPDATE reading_circles SET updated_at = ? WHERE id = ?").bind(nowMs, circleId).run();
    return json({ ok: true, dates, done: body.done }, 200, request);
  }

  // 6. POST /v2/circles/:id/invite/rotate — owner rotates invite code
  const rotateMatch = /^\/v2\/circles\/([^/]+)\/invite\/rotate$/.exec(path);
  if (rotateMatch && method === "POST") {
    const circleId = rotateMatch[1]!;
    const role = await getMemberRole(env.DB, circleId, userId);
    if (!role) return json({ error: "Circle not found" }, 404, request);
    if (role !== "owner") return json({ error: "Only the circle creator can rotate the invite link" }, 403, request);

    const inviteCode = newInviteCode();
    await env.DB
      .prepare("UPDATE reading_circles SET invite_code = ?, updated_at = ? WHERE id = ?")
      .bind(inviteCode, nowMs, circleId)
      .run();
    return json({ inviteCode }, 200, request);
  }

  // 7. DELETE /v2/circles/:id/members/self — leave circle
  const leaveMatch = /^\/v2\/circles\/([^/]+)\/members\/self$/.exec(path);
  if (leaveMatch && method === "DELETE") {
    const circleId = leaveMatch[1]!;
    if (!(await getMemberRole(env.DB, circleId, userId))) return json({ error: "Circle not found" }, 404, request);

    await removeMemberAndReconcile(env.DB, circleId, userId, nowMs);
    return json({ left: true, circleId }, 200, request);
  }

  // 8. PUT / DELETE /v2/circles/:id
  const circleMatch = /^\/v2\/circles\/([^/]+)$/.exec(path);
  if (circleMatch) {
    const circleId = circleMatch[1]!;
    const role = await getMemberRole(env.DB, circleId, userId);
    if (!role) return json({ error: "Circle not found" }, 404, request);

    if (method === "DELETE") {
      if (role !== "owner") {
        return json({ error: "Only the circle creator can delete this circle" }, 403, request);
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM reading_circle_checks WHERE circle_id = ?").bind(circleId),
        env.DB.prepare("DELETE FROM reading_circle_members WHERE circle_id = ?").bind(circleId),
        env.DB.prepare("DELETE FROM reading_circles WHERE id = ?").bind(circleId),
      ]);
      return json({ deleted: true, circleId }, 200, request);
    }

    if (method === "PUT") {
      const body = await readJsonBody(request);
      if (!body) return json({ error: "invalid JSON" }, 400, request);

      if (body.displayName !== undefined) {
        const displayName = cleanDisplayName(body.displayName);
        if (!displayName) return json({ error: "displayName must be 1..40 characters" }, 400, request);
        await env.DB
          .prepare("UPDATE reading_circle_members SET display_name = ? WHERE circle_id = ? AND user_id = ?")
          .bind(displayName, circleId, userId)
          .run();
      }

      const wantsCircleEdit =
        body.plan !== undefined || body.planName !== undefined || body.startDate !== undefined;
      if (wantsCircleEdit) {
        if (role !== "owner") {
          return json({ error: "Only the circle creator can update the plan or start date" }, 403, request);
        }
        const cur = await env.DB
          .prepare("SELECT plan_id, plan_name, plan_json, start_date FROM reading_circles WHERE id = ?")
          .bind(circleId)
          .first<{ plan_id: string; plan_name: string; plan_json: string | null; start_date: string }>();
        if (!cur) return json({ error: "Circle not found" }, 404, request);

        let nextPlanName = cur.plan_name;
        let nextPlanJson = cur.plan_json;
        let nextStartDate = cur.start_date;

        if (body.planName !== undefined) {
          const cleaned = cleanPlanName(body.planName);
          if (!cleaned) return json({ error: "planName must be 1..120 characters" }, 400, request);
          nextPlanName = cleaned;
        }
        if (body.startDate !== undefined) {
          if (!isValidIsoDate(body.startDate)) return json({ error: "startDate must be YYYY-MM-DD" }, 400, request);
          nextStartDate = body.startDate;
        }
        if (body.plan !== undefined) {
          if (body.plan === null) {
            nextPlanJson = null;
          } else {
            const parsedPlan = parseCustomPlan(body.plan, cur.plan_id);
            if ("error" in parsedPlan) return json({ error: parsedPlan.error }, 400, request);
            nextPlanJson = parsedPlan.jsonText;
            nextPlanName = parsedPlan.plan.name;
          }
        }

        await env.DB
          .prepare(
            "UPDATE reading_circles SET plan_name = ?, plan_json = ?, start_date = ?, updated_at = ? WHERE id = ?",
          )
          .bind(nextPlanName, nextPlanJson, nextStartDate, nowMs, circleId)
          .run();
      }

      const snapshot = await loadCircleSnapshot(env.DB, circleId, userId);
      return json({ circle: snapshot }, 200, request);
    }
  }

  return json({ error: "not found" }, 404, request);
}
