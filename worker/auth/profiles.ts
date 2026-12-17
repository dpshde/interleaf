/**
 * Opt-in Mini-Public Profiles (`/v2/profile*`, `/v2/profiles/:handle*`, and `/u/:handle/avatar`)
 * for Interleaf + route.bible.
 *
 * - Stored in shared D1 (`user_profiles`, `user_profile_avatars`) alongside `reading_circles`
 *   so handle lookups, avatar thumbnails, and shared-circle queries run in pure SQL without
 *   waking private `UserLeafDO` instances on every public read.
 * - `proofs_mastered_count` and reading plan summaries are projected from the owner's
 *   `UserLeafDO` (`/_internal/proofs-summary`) on save and on a 5-minute TTL.
 */

import { AUTH_IP_WINDOW_MS, type AuthEnv, bumpRateLimit, clientIp, verifyBearerOrCookie } from "./auth";
import { CORS_HEADERS, cookieWriteOriginError, corsHeadersFor, hasReadScope, withRequestCors } from "./clients";
import {
  HANDLE_RE,
  MAX_AVATAR_BYTES,
  MIN_AVATAR_BYTES,
  avatarUrlFor,
  cleanDisplayName,
  decodeBase64,
  detectAvatarMime,
  encodeBase64,
  normalizeHandle,
  normalizeNudgeContact,
} from "./profile-media";
import type { D1DatabaseLike } from "./types";

export { HANDLE_RE, MAX_AVATAR_BYTES, avatarUrlFor, detectAvatarMime, normalizeHandle, normalizeNudgeContact };
export const PROFILE_VIEW_PER_IP_MAX = 180;
export const PROFILE_MASTERY_TTL_MS = 5 * 60_000;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const BUILT_IN_SCHEDULE_PLANS: Readonly<Record<string, { name: string; totalDays: number }>> = {
  "bible-in-a-year": { name: "The Bible in a Year", totalDays: 365 },
  "new-testament-90": { name: "New Testament in 90 Days", totalDays: 90 },
  "psalms-proverbs-31": { name: "Psalms & Proverbs in 31 Days", totalDays: 31 },
};

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const parts = value.split("-").map(Number);
  const y = parts[0]!;
  const m = parts[1]!;
  const d = parts[2]!;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export interface MyProfile {
  handle: string;
  displayName: string;
  isPublic: boolean;
  versesMastered: number;
  avatarUrl: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SharedPlanStatus {
  circleId: string;
  planId: string;
  planName: string;
  startDate: string;
  totalDays: number | null;
  daysCompleted: number;
  streak: number;
  readToday: boolean;
  lastCheckedDate: string | null;
  recentDates: Array<{ date: string; done: boolean }>;
}

export interface ProfileReadingPlan {
  planId: string;
  planName: string;
  totalDays: number | null;
  daysCompleted: number;
  status: "completed" | "active";
  isCurrent: boolean;
  lastCheckedDate: string | null;
}

export interface PublicProfileSnapshot {
  handle: string;
  displayName: string;
  isPublic: boolean;
  isSelf: boolean;
  versesMastered: number;
  avatarUrl: string | null;
  memberSince: number;
  sharedPlans: SharedPlanStatus[];
  activePlans: ProfileReadingPlan[];
  completedPlans: ProfileReadingPlan[];
}

interface ProfileRow {
  user_id: string;
  handle: string;
  display_name: string;
  is_public: number;
  proofs_mastered_count: number;
  proofs_updated_at: number;
  plans_summary_json?: string | null;
  avatar_updated_at?: number | null;
  created_at: number;
  updated_at: number;
}

interface AvatarRow {
  mime: string;
  data_b64: string;
  updated_at: number;
}

function json(body: unknown, status = 200, request?: Request): Response {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "content-type": "application/json", "cache-control": "no-store" },
  });
  return request ? withRequestCors(res, request) : res;
}

function isoDateFromMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function addDaysUtc(isoDate: string, delta: number): string {
  const parts = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]! + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function countCustomPlanDays(planJson: string | null): number | null {
  if (!planJson) return null;
  try {
    const parsed = JSON.parse(planJson) as { readings?: unknown };
    return Array.isArray(parsed.readings) ? parsed.readings.length : null;
  } catch {
    return null;
  }
}

function parsePlansSummaryJson(raw: string | null | undefined): ProfileReadingPlan[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ProfileReadingPlan[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.planId !== "string" || typeof r.planName !== "string") continue;
      const daysCompleted =
        typeof r.daysCompleted === "number" && Number.isFinite(r.daysCompleted)
          ? Math.max(0, Math.floor(r.daysCompleted))
          : 0;
      const totalDays =
        typeof r.totalDays === "number" && Number.isFinite(r.totalDays) && r.totalDays > 0
          ? Math.floor(r.totalDays)
          : null;
      const status =
        r.status === "completed" || (totalDays !== null && daysCompleted >= totalDays)
          ? "completed"
          : "active";
      out.push({
        planId: r.planId,
        planName: r.planName,
        totalDays,
        daysCompleted,
        status,
        isCurrent: Boolean(r.isCurrent),
        lastCheckedDate: typeof r.lastCheckedDate === "string" ? r.lastCheckedDate : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchUserLeafProfileSummary(
  env: AuthEnv,
  userId: string,
): Promise<{ versesMastered: number; hasSrsData: boolean; readingPlans: ProfileReadingPlan[] }> {
  try {
    const stub = env.USER_LEAFS.get(env.USER_LEAFS.idFromName(userId));
    const res = await stub.fetch("https://user-leaf.internal/_internal/proofs-summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    if (!res.ok) return { versesMastered: 0, hasSrsData: false, readingPlans: [] };
    const body = (await res.json()) as {
      versesMastered?: unknown;
      hasSrsData?: unknown;
      readingPlans?: unknown;
    };
    const versesMastered =
      typeof body.versesMastered === "number" && Number.isFinite(body.versesMastered) && body.versesMastered >= 0
        ? Math.floor(body.versesMastered)
        : 0;
    const hasSrsData = Boolean(body.hasSrsData) || versesMastered > 0;
    const readingPlans = Array.isArray(body.readingPlans)
      ? parsePlansSummaryJson(JSON.stringify(body.readingPlans))
      : [];
    return { versesMastered, hasSrsData, readingPlans };
  } catch {
    return { versesMastered: 0, hasSrsData: false, readingPlans: [] };
  }
}

async function mergeUserCirclePlans(
  db: D1DatabaseLike,
  ownerUserId: string,
  libraryPlans: readonly ProfileReadingPlan[],
): Promise<{ activePlans: ProfileReadingPlan[]; completedPlans: ProfileReadingPlan[] }> {
  const byPlanId = new Map<string, ProfileReadingPlan>();
  for (const p of libraryPlans) byPlanId.set(p.planId, { ...p });

  const circleRows = await db
    .prepare(
      `SELECT c.id, c.plan_id, c.plan_name, c.plan_json,
              COUNT(k.date) AS done_count,
              MAX(k.date) AS last_date
       FROM reading_circles c
       INNER JOIN reading_circle_members m ON m.circle_id = c.id AND m.user_id = ?
       LEFT JOIN reading_circle_checks k ON k.circle_id = c.id AND k.user_id = ?
       GROUP BY c.id`,
    )
    .bind(ownerUserId, ownerUserId)
    .all<{
      id: string;
      plan_id: string;
      plan_name: string;
      plan_json: string | null;
      done_count: number;
      last_date: string | null;
    }>();

  for (const row of circleRows.results ?? []) {
    const doneCount = Number(row.done_count ?? 0);
    const totalDays = countCustomPlanDays(row.plan_json) ?? BUILT_IN_SCHEDULE_PLANS[row.plan_id]?.totalDays ?? null;
    const existing = byPlanId.get(row.plan_id);
    const mergedDays = Math.max(existing?.daysCompleted ?? 0, doneCount);
    const mergedTotal = existing?.totalDays ?? totalDays;
    const mergedLast =
      existing?.lastCheckedDate && row.last_date
        ? existing.lastCheckedDate > row.last_date
          ? existing.lastCheckedDate
          : row.last_date
        : existing?.lastCheckedDate ?? row.last_date ?? null;
    const status = mergedTotal !== null && mergedTotal > 0 && mergedDays >= mergedTotal ? "completed" : "active";
    byPlanId.set(row.plan_id, {
      planId: row.plan_id,
      planName: existing?.planName || row.plan_name,
      totalDays: mergedTotal,
      daysCompleted: mergedDays,
      status,
      isCurrent: existing?.isCurrent ?? false,
      lastCheckedDate: mergedLast,
    });
  }

  const all = [...byPlanId.values()].sort(
    (a, b) =>
      Number(b.isCurrent) - Number(a.isCurrent) ||
      (b.lastCheckedDate ?? "").localeCompare(a.lastCheckedDate ?? "") ||
      b.daysCompleted - a.daysCompleted ||
      a.planName.localeCompare(b.planName),
  );
  return {
    activePlans: all.filter((p) => p.status === "active").slice(0, 12),
    completedPlans: all.filter((p) => p.status === "completed").slice(0, 12),
  };
}

export async function eraseUserProfile(db: D1DatabaseLike, userId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM user_profile_avatars WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_profiles WHERE user_id = ?").bind(userId),
  ]);
}

async function loadSharedPlansForViewer(
  db: D1DatabaseLike,
  ownerUserId: string,
  viewerUserId: string,
  todayIso: string,
): Promise<SharedPlanStatus[]> {
  const isSelf = ownerUserId === viewerUserId;
  const circlesRes = isSelf
    ? await db
        .prepare(
          `SELECT c.id, c.plan_id, c.plan_name, c.plan_json, c.start_date
           FROM reading_circles c
           INNER JOIN reading_circle_members m ON m.circle_id = c.id
           WHERE m.user_id = ?
           ORDER BY c.updated_at DESC, c.created_at DESC`,
        )
        .bind(ownerUserId)
        .all<{ id: string; plan_id: string; plan_name: string; plan_json: string | null; start_date: string }>()
    : await db
        .prepare(
          `SELECT c.id, c.plan_id, c.plan_name, c.plan_json, c.start_date
           FROM reading_circles c
           INNER JOIN reading_circle_members mo ON mo.circle_id = c.id AND mo.user_id = ?
           INNER JOIN reading_circle_members mv ON mv.circle_id = c.id AND mv.user_id = ?
           ORDER BY c.updated_at DESC, c.created_at DESC`,
        )
        .bind(ownerUserId, viewerUserId)
        .all<{ id: string; plan_id: string; plan_name: string; plan_json: string | null; start_date: string }>();

  const circles = circlesRes.results ?? [];
  if (circles.length === 0) return [];

  const placeholders = circles.map(() => "?").join(",");
  const circleIds = circles.map((c) => c.id);
  const checksRes = await db
    .prepare(
      `SELECT circle_id, date
       FROM reading_circle_checks
       WHERE user_id = ? AND circle_id IN (${placeholders})
       ORDER BY date ASC`,
    )
    .bind(ownerUserId, ...circleIds)
    .all<{ circle_id: string; date: string }>();

  const datesByCircle = new Map<string, Set<string>>();
  const lastDateByCircle = new Map<string, string>();
  for (const row of checksRes.results ?? []) {
    let set = datesByCircle.get(row.circle_id);
    if (!set) {
      set = new Set();
      datesByCircle.set(row.circle_id, set);
    }
    set.add(row.date);
    const prev = lastDateByCircle.get(row.circle_id);
    if (!prev || row.date > prev) lastDateByCircle.set(row.circle_id, row.date);
  }

  const recentWindow: string[] = [];
  for (let delta = -6; delta <= 0; delta += 1) {
    recentWindow.push(addDaysUtc(todayIso, delta));
  }

  const computeStreak = (checked: Set<string>): number => {
    let cur = checked.has(todayIso) ? todayIso : addDaysUtc(todayIso, -1);
    if (!checked.has(cur)) return 0;
    let count = 0;
    while (checked.has(cur) && count < 4000) {
      count += 1;
      cur = addDaysUtc(cur, -1);
    }
    return count;
  };

  return circles.map((c) => {
    const checked = datesByCircle.get(c.id) ?? new Set<string>();
    return {
      circleId: c.id,
      planId: c.plan_id,
      planName: c.plan_name,
      startDate: c.start_date,
      totalDays: countCustomPlanDays(c.plan_json) ?? BUILT_IN_SCHEDULE_PLANS[c.plan_id]?.totalDays ?? null,
      daysCompleted: checked.size,
      streak: computeStreak(checked),
      readToday: checked.has(todayIso),
      lastCheckedDate: lastDateByCircle.get(c.id) ?? null,
      recentDates: recentWindow.map((date) => ({ date, done: checked.has(date) })),
    };
  });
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

export async function handleProfiles(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const isOwnProfile = path === "/v2/profile";
  const isOwnAvatar = path === "/v2/profile/avatar";
  const isOwnContact = path === "/v2/profile/contact";
  // Serve public avatar thumbnails on both `/v2/profiles/:handle/avatar` (Web proxy)
  // and `/u/:handle/avatar` (direct iOS `account.route.bible/u/<handle>/avatar` reads).
  const publicAvatarMatch =
    /^\/v2\/profiles\/([^/]+)\/avatar$/.exec(path) ?? /^\/u\/([^/]+)\/avatar$/.exec(path);
  const publicMatch = !publicAvatarMatch ? /^\/v2\/profiles\/([^/]+)$/.exec(path) : null;
  if (!isOwnProfile && !isOwnAvatar && !isOwnContact && !publicMatch && !publicAvatarMatch) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }

  const csrf = cookieWriteOriginError(request);
  if (csrf) return json({ error: csrf }, 403, request);

  const nowMs = env.now ? env.now() : Date.now();
  const method = request.method;

  // 1a. Public avatar binary read: GET /v2/profiles/:handle/avatar or GET /u/:handle/avatar
  if (publicAvatarMatch && (method === "GET" || method === "HEAD")) {
    const rawHandle = decodeURIComponent(publicAvatarMatch[1]!);
    const handle = rawHandle.trim().toLowerCase().replace(/^@+/, "");
    if (!HANDLE_RE.test(handle)) return new Response("Not found", { status: 404 });

    const [profileRow, verified] = await Promise.all([
      env.DB
        .prepare("SELECT user_id, is_public FROM user_profiles WHERE handle = ?")
        .bind(handle)
        .first<{ user_id: string; is_public: number }>(),
      verifyBearerOrCookie(env, request),
    ]);
    if (!profileRow) return new Response("Not found", { status: 404 });
    const isSelf = verified?.parsed.userId === profileRow.user_id;
    if (!profileRow.is_public && !isSelf) return new Response("Not found", { status: 404 });

    const avatar = await env.DB
      .prepare("SELECT mime, data_b64, updated_at FROM user_profile_avatars WHERE user_id = ?")
      .bind(profileRow.user_id)
      .first<AvatarRow>();
    if (!avatar) return new Response("Not found", { status: 404 });

    const bytes = decodeBase64(avatar.data_b64);
    if (!bytes) return new Response("Not found", { status: 404 });
    const detected = detectAvatarMime(bytes);
    if (!detected) return new Response("Not found", { status: 404 });

    const isVersionedPublic = Boolean(profileRow.is_public) && url.searchParams.has("v");
    const headers: Record<string, string> = {
      ...CORS_HEADERS,
      "content-type": detected,
      "content-length": String(bytes.byteLength),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": isVersionedPublic ? "public, max-age=31536000, immutable" : "private, max-age=300",
    };
    if (!isVersionedPublic) headers.vary = "Cookie";
    return withRequestCors(new Response(method === "HEAD" ? null : bytes, { status: 200, headers }), request);
  }

  // 1b. Public profile read: GET /v2/profiles/:handle (optional auth reveals shared circles only; NEVER returns phone)
  if (publicMatch && method === "GET") {
    const ip = clientIp(request);
    if (ip) {
      const limit = await bumpRateLimit(
        env.DB,
        `profile_view_ip:${ip}`,
        PROFILE_VIEW_PER_IP_MAX,
        AUTH_IP_WINDOW_MS,
        nowMs,
      );
      if (!limit.ok) return json({ error: "Too many requests" }, 429, request);
    }

    const rawHandle = decodeURIComponent(publicMatch[1]!);
    const handle = rawHandle.trim().toLowerCase().replace(/^@+/, "");
    if (!HANDLE_RE.test(handle)) return json({ error: "Profile not found" }, 404, request);

    const [row, verified] = await Promise.all([
      env.DB
        .prepare(
          `SELECT p.user_id, p.handle, p.display_name, p.is_public, p.proofs_mastered_count,
                  p.proofs_updated_at, p.plans_summary_json, a.updated_at AS avatar_updated_at,
                  p.created_at, p.updated_at
           FROM user_profiles p
           LEFT JOIN user_profile_avatars a ON a.user_id = p.user_id
           WHERE p.handle = ?`,
        )
        .bind(handle)
        .first<ProfileRow>(),
      verifyBearerOrCookie(env, request),
    ]);

    if (!row) return json({ error: "Profile not found" }, 404, request);
    const viewerUserId = verified?.parsed.userId ?? null;
    const isSelf = viewerUserId === row.user_id;
    if (!row.is_public && !isSelf) {
      return json({ error: "Profile not found" }, 404, request);
    }

    const qToday = url.searchParams.get("today")?.trim();
    const todayIso = isValidIsoDate(qToday) ? qToday : isoDateFromMs(nowMs);

    let versesMastered = row.proofs_mastered_count;
    let libraryPlans = parsePlansSummaryJson(row.plans_summary_json);
    if (isSelf || row.plans_summary_json == null || nowMs - row.proofs_updated_at >= PROFILE_MASTERY_TTL_MS) {
      const fresh = await fetchUserLeafProfileSummary(env, row.user_id);
      if (fresh.hasSrsData || row.proofs_mastered_count === 0) {
        versesMastered = fresh.versesMastered;
      }
      if (fresh.readingPlans.length > 0 || libraryPlans.length === 0) {
        libraryPlans = fresh.readingPlans;
      }
      await env.DB
        .prepare("UPDATE user_profiles SET proofs_mastered_count = ?, proofs_updated_at = ?, plans_summary_json = ? WHERE user_id = ?")
        .bind(versesMastered, nowMs, JSON.stringify(libraryPlans), row.user_id)
        .run();
    }

    const [sharedPlans, mergedPlans] = await Promise.all([
      viewerUserId ? loadSharedPlansForViewer(env.DB, row.user_id, viewerUserId, todayIso) : Promise.resolve([]),
      mergeUserCirclePlans(env.DB, row.user_id, libraryPlans),
    ]);

    const snapshot: PublicProfileSnapshot = {
      handle: row.handle,
      displayName: row.display_name,
      isPublic: Boolean(row.is_public),
      isSelf,
      versesMastered,
      avatarUrl: avatarUrlFor(row.handle, row.avatar_updated_at),
      memberSince: row.created_at,
      sharedPlans,
      activePlans: mergedPlans.activePlans,
      completedPlans: mergedPlans.completedPlans,
    };
    return json({ profile: snapshot }, 200, request);
  }

  if (!isOwnProfile && !isOwnAvatar && !isOwnContact) return json({ error: "not found" }, 404, request);

  // 2. Authenticated owner profile routes: /v2/profile, /v2/profile/avatar, /v2/profile/contact
  const verified = await verifyBearerOrCookie(env, request);
  if (!verified) return json({ error: "unauthorized" }, 401, request);
  const userId = verified.parsed.userId;

  const canWriteProfile = verified.scopes.includes("*") || verified.scopes.includes("schedules:write");

  // 2a. Opt-in nudge contact: phone OR email (shared ONLY with authenticated Reading Circle members, never public)
  if (isOwnContact) {
    if (method !== "PUT") return json({ error: "method not allowed" }, 405, request);
    if (!canWriteProfile) return json({ error: "owner or schedules:write scope required" }, 403, request);
    const body = await readJsonBody(request);
    if (!body) return json({ error: "invalid JSON" }, 400, request);
    const rawContact = "nudgeContact" in body ? body.nudgeContact : "contact" in body ? body.contact : body.phone;
    const parsed = normalizeNudgeContact(rawContact);
    if (!parsed.ok) return json({ error: parsed.error }, 400, request);
    await env.DB.prepare("UPDATE users SET nudge_contact = ? WHERE id = ?").bind(parsed.contact, userId).run();
    return json({ nudgeContact: parsed.contact }, 200, request);
  }

  // 2b. Mini-profile avatar thumbnail upload / delete (<= 24 KB raw WebP/JPEG/PNG)
  if (isOwnAvatar) {
    if (!canWriteProfile) return json({ error: "owner or schedules:write scope required" }, 403, request);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM user_profile_avatars WHERE user_id = ?").bind(userId).run();
      return json({ deleted: true, avatarUrl: null }, 200, request);
    }
    if (method !== "PUT") return json({ error: "method not allowed" }, 405, request);

    let bytes: Uint8Array | null = null;
    const ct = (request.headers.get("content-type") ?? "").toLowerCase();
    if (ct.startsWith("image/")) {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_AVATAR_BYTES) {
        return json({ error: `Avatar must be <= ${Math.round(MAX_AVATAR_BYTES / 1024)} KB` }, 413, request);
      }
      bytes = new Uint8Array(buf);
    } else {
      const body = await readJsonBody(request);
      if (!body) return json({ error: "invalid JSON" }, 400, request);
      let b64 = "";
      if (typeof body.dataUrl === "string") {
        const m = /^data:image\/(?:webp|jpeg|png);base64,([A-Za-z0-9+/=\s]+)$/i.exec(body.dataUrl.trim());
        if (!m?.[1]) return json({ error: "Avatar must be a WebP, JPEG, or PNG image" }, 400, request);
        b64 = m[1];
      } else if (typeof body.dataBase64 === "string") {
        b64 = body.dataBase64;
      } else {
        return json({ error: "dataUrl or dataBase64 is required" }, 400, request);
      }
      bytes = decodeBase64(b64);
    }

    if (!bytes || bytes.byteLength < MIN_AVATAR_BYTES) {
      return json({ error: "Avatar image is empty or invalid" }, 400, request);
    }
    if (bytes.byteLength > MAX_AVATAR_BYTES) {
      return json({ error: `Avatar must be <= ${Math.round(MAX_AVATAR_BYTES / 1024)} KB` }, 413, request);
    }
    const detected = detectAvatarMime(bytes);
    if (!detected) {
      return json({ error: "Avatar must be a valid WebP, JPEG, or PNG image" }, 400, request);
    }

    const encoded = encodeBase64(bytes);
    await env.DB
      .prepare(
        `INSERT INTO user_profile_avatars (user_id, mime, data_b64, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           mime = excluded.mime,
           data_b64 = excluded.data_b64,
           updated_at = excluded.updated_at`,
      )
      .bind(userId, detected, encoded, nowMs)
      .run();

    const prof = await env.DB
      .prepare("SELECT handle FROM user_profiles WHERE user_id = ?")
      .bind(userId)
      .first<{ handle: string }>();
    return json(
      {
        avatarVersion: nowMs,
        avatarUrl: avatarUrlFor(prof?.handle, nowMs),
      },
      200,
      request,
    );
  }

  if (method === "GET") {
    if (!hasReadScope(verified.scopes)) return json({ error: "read scope required" }, 403, request);
    const [row, userRow, avatarRow, freshSummary] = await Promise.all([
      env.DB
        .prepare(
          `SELECT p.user_id, p.handle, p.display_name, p.is_public, p.proofs_mastered_count,
                  p.proofs_updated_at, p.plans_summary_json, a.updated_at AS avatar_updated_at,
                  p.created_at, p.updated_at
           FROM user_profiles p
           LEFT JOIN user_profile_avatars a ON a.user_id = p.user_id
           WHERE p.user_id = ?`,
        )
        .bind(userId)
        .first<ProfileRow>(),
      env.DB.prepare("SELECT nudge_contact FROM users WHERE id = ?").bind(userId).first<{ nudge_contact: string | null }>(),
      env.DB.prepare("SELECT updated_at FROM user_profile_avatars WHERE user_id = ?").bind(userId).first<{ updated_at: number }>(),
      fetchUserLeafProfileSummary(env, userId),
    ]);
    const versesMastered =
      freshSummary.hasSrsData || !row || row.proofs_mastered_count === 0
        ? freshSummary.versesMastered
        : row.proofs_mastered_count;
    const plansJson =
      freshSummary.readingPlans.length > 0 || !row?.plans_summary_json
        ? JSON.stringify(freshSummary.readingPlans)
        : row.plans_summary_json;
    if (row && (row.proofs_mastered_count !== versesMastered || row.plans_summary_json !== plansJson)) {
      await env.DB
        .prepare("UPDATE user_profiles SET proofs_mastered_count = ?, proofs_updated_at = ?, plans_summary_json = ? WHERE user_id = ?")
        .bind(versesMastered, nowMs, plansJson, userId)
        .run();
    }
    const profile: MyProfile | null = row
      ? {
          handle: row.handle,
          displayName: row.display_name,
          isPublic: Boolean(row.is_public),
          versesMastered,
          avatarUrl: avatarUrlFor(row.handle, row.avatar_updated_at),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
    return json(
      {
        profile,
        versesMastered,
        nudgeContact: userRow?.nudge_contact ?? null,
        avatarVersion: avatarRow?.updated_at ?? null,
      },
      200,
      request,
    );
  }

  if (!canWriteProfile) {
    return json({ error: "owner or schedules:write scope required" }, 403, request);
  }

  if (method === "DELETE") {
    await eraseUserProfile(env.DB, userId);
    return json({ deleted: true }, 200, request);
  }

  if (method === "PUT") {
    const body = await readJsonBody(request);
    if (!body) return json({ error: "invalid JSON" }, 400, request);

    const handle = normalizeHandle(body.handle);
    if (!handle) {
      return json(
        { error: "Handle must be 2–30 lowercase letters, numbers, hyphens, or underscores (and not reserved)" },
        400,
        request,
      );
    }
    const displayName = cleanDisplayName(body.displayName);
    if (!displayName) return json({ error: "displayName must be 1..40 characters" }, 400, request);
    const isPublic = body.isPublic === undefined ? true : Boolean(body.isPublic);

    let nextContact: string | null | undefined;
    if ("nudgeContact" in body || "contact" in body || "phone" in body) {
      const rawContact = "nudgeContact" in body ? body.nudgeContact : "contact" in body ? body.contact : body.phone;
      const parsedContact = normalizeNudgeContact(rawContact);
      if (!parsedContact.ok) return json({ error: parsedContact.error }, 400, request);
      nextContact = parsedContact.contact;
    }

    const existingByHandle = await env.DB
      .prepare("SELECT user_id FROM user_profiles WHERE handle = ?")
      .bind(handle)
      .first<{ user_id: string }>();
    if (existingByHandle && existingByHandle.user_id !== userId) {
      return json({ error: "That handle is already taken" }, 409, request);
    }

    const [existingSelf, avatarRow, freshSummary] = await Promise.all([
      env.DB
        .prepare("SELECT created_at, proofs_mastered_count, plans_summary_json FROM user_profiles WHERE user_id = ?")
        .bind(userId)
        .first<{ created_at: number; proofs_mastered_count: number; plans_summary_json: string | null }>(),
      env.DB.prepare("SELECT updated_at FROM user_profile_avatars WHERE user_id = ?").bind(userId).first<{ updated_at: number }>(),
      fetchUserLeafProfileSummary(env, userId),
    ]);
    const versesMastered =
      freshSummary.hasSrsData || !existingSelf || existingSelf.proofs_mastered_count === 0
        ? freshSummary.versesMastered
        : existingSelf.proofs_mastered_count;
    const plansJson =
      freshSummary.readingPlans.length > 0 || !existingSelf?.plans_summary_json
        ? JSON.stringify(freshSummary.readingPlans)
        : existingSelf.plans_summary_json;
    const createdAt = existingSelf?.created_at ?? nowMs;

    await env.DB
      .prepare(
        `INSERT INTO user_profiles (user_id, handle, display_name, is_public, proofs_mastered_count, proofs_updated_at, plans_summary_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           handle = excluded.handle,
           display_name = excluded.display_name,
           is_public = excluded.is_public,
           proofs_mastered_count = excluded.proofs_mastered_count,
           proofs_updated_at = excluded.proofs_updated_at,
           plans_summary_json = excluded.plans_summary_json,
           updated_at = excluded.updated_at`,
      )
      .bind(userId, handle, displayName, isPublic ? 1 : 0, versesMastered, nowMs, plansJson, createdAt, nowMs)
      .run();

    if (nextContact !== undefined) {
      await env.DB.prepare("UPDATE users SET nudge_contact = ? WHERE id = ?").bind(nextContact, userId).run();
    }

    const profile: MyProfile = {
      handle,
      displayName,
      isPublic,
      versesMastered,
      avatarUrl: avatarUrlFor(handle, avatarRow?.updated_at),
      createdAt,
      updatedAt: nowMs,
    };
    return json({ profile, ...(nextContact !== undefined ? { nudgeContact: nextContact } : {}) }, 200, request);
  }

  return json({ error: "method not allowed" }, 405, request);
}
