#!/usr/bin/env bun
/**
 * Read-only Cloudflare production usage snapshot for Interleaf.
 *
 * Infers account, Durable Object (`UserLeafDO`), and anonymous edge/RUM usage
 * strictly via the `cf` CLI without hardcoding deployment IDs or reading PII:
 *   - Auto-discovers D1 (`DB`) and Durable Object (`USER_LEAFS`) bindings from
 *     the deployed Worker (`INTERLEAF_WORKER_NAME`, default `interleaf`)
 *   - Queries aggregate D1 auth directory stats (never emails, names, or IDs)
 *   - Lists `UserLeafDO` instances and queries `events.durableObjectsInvocations`
 *     to classify active sync users vs. rejected-token and ephemeral test DOs
 *   - Optionally queries Cloudflare Web Analytics (RUM) and zone HTTP traffic
 *     when a custom domain is configured (`INTERLEAF_DOMAINS` or `--domain`)
 *
 * Usage:
 *   mise run usage
 *   mise run usage:do
 *   mise run usage -- --days 30 --daily
 *   mise run usage -- --only do,users --json
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Section = "users" | "do" | "traffic";
type DoProfile = "active-sync" | "auth-rejected" | "ephemeral-test" | "probe" | "other";

interface CliOptions {
  days: number;
  daily: boolean;
  json: boolean;
  sections: Set<Section>;
  worker: string;
  domain: string | null;
  accountId: string | null;
  dbId: string | null;
  doNamespaceId: string | null;
}

interface CmdResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  notFound: boolean;
}

interface DiscoveryResult {
  worker: string;
  accountId: string | null;
  dbId: string | null;
  doNamespaceId: string | null;
  domain: string | null;
  zoneId: string | null;
  zoneActivatedOn: string | null;
  rumSiteTag: string | null;
  notes: string[];
}

interface UserRowAnonymized {
  createdUtc: string;
  hasEmail: boolean;
  hasApple: boolean;
  hasGoogle: boolean;
  passkeys: number;
  hasProfile: boolean | null;
  circles: number | null;
}

interface UsersReport {
  status: "ok" | "skip" | "error";
  detail?: string;
  dbId?: string;
  totals?: {
    users: number;
    withEmail: number;
    withApple: number;
    withGoogle: number;
    passkeyOnly: number;
    passkeys: number;
    usersWithPasskey: number;
    userProfiles: number | null;
    sshKeys: number | null;
    readingCircles: number | null;
    usersInCircles: number | null;
  };
  accounts?: UserRowAnonymized[];
}

interface DoDailyPoint {
  day: string;
  invocations: number;
  respBytes: number;
  cpuMs: number;
  types: Record<string, number>;
}

interface DoObjectSummary {
  prefix: string;
  invocations: number;
  respBytes: number;
  avgRespBytes: number;
  cpuMs: number;
  wallSec: number;
  activeDays: number;
  firstUtc: string;
  lastUtc: string;
  spanSec: number;
  breakdown: Record<string, number>;
  inferredProfile: DoProfile;
  daily?: DoDailyPoint[];
}

interface DoReport {
  status: "ok" | "skip" | "error";
  detail?: string;
  namespaceId?: string;
  windowDays: number;
  abrMultiplier?: number | null;
  namespaceTotals?: {
    totalObjects: number;
    storedDataObjects: number;
  };
  activeInWindow?: number;
  profileCounts?: Record<DoProfile, number>;
  objects?: DoObjectSummary[];
}

interface TrafficReport {
  status: "ok" | "skip" | "error";
  detail?: string;
  domain?: string;
  zoneId?: string;
  zoneActivatedOn?: string | null;
  windowDays: number;
  rum?: {
    status: "ok" | "skip" | "error";
    detail?: string;
    siteTag?: string;
    abrMultiplier: number | null;
    humanPageloads: number;
    distinctTuples: number;
    countryCount: number;
    topCountries: Array<{ country: string; pageloads: number }>;
  };
  http?: {
    status: "ok" | "skip" | "error";
    detail?: string;
    abrMultiplier: number | null;
    totalRequests: number;
    html200NonVerifiedBot: number;
    apiRequests: number;
    daily: Array<{
      day: string;
      totalRequests: number;
      html200NonVerifiedBot: number;
      apiRequests: number;
    }>;
  };
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI_TIMEOUT_MS = 20_000;
const HEX_OR_UUID_RE = /^[a-f0-9-]{8,64}$/i;

function envStr(key: string): string | null {
  const val = process.env[key]?.trim();
  return val ? val : null;
}

function firstEnvList(key: string): string | null {
  const raw = envStr(key);
  if (!raw) return null;
  const first = raw
    .split(",")
    .map((s) => s.trim())
    .find(Boolean);
  return first ?? null;
}

function printHelp(): void {
  console.log(`Usage: bun run scripts/usage.ts [options]

Read-only Cloudflare production usage snapshot for Interleaf (zero PII).

Options:
  --days <N>            Analytics lookback window in days, 1..30 (default: 7)
  --daily               Include per-day tables for active DOs and edge HTTP traffic
  --only <list>         Comma-separated sections: users, do, traffic (default: all)
  --worker <name>       Cloudflare Worker name (default: $INTERLEAF_WORKER_NAME or "interleaf")
  --domain <host>       Custom domain for zone/RUM analytics (default: first $INTERLEAF_DOMAINS)
  --account <id>        Cloudflare account tag (default: $CLOUDFLARE_ACCOUNT_ID or auto-discovered)
  --db <uuid>           D1 database UUID (default: $INTERLEAF_AUTH_D1_ID or Worker DB binding)
  --do-namespace <id>   Durable Object namespace ID (default: Worker USER_LEAFS binding)
  --json                Output machine-readable JSON
  -h, --help            Show this help`);
}

function parseArgs(argv: string[]): CliOptions {
  let days = 7;
  let daily = false;
  let json = false;
  let sections = new Set<Section>(["users", "do", "traffic"]);
  let worker = envStr("INTERLEAF_WORKER_NAME") ?? "interleaf";
  let domain = firstEnvList("INTERLEAF_DOMAINS");
  let accountId = envStr("CLOUDFLARE_ACCOUNT_ID");
  let dbId = envStr("INTERLEAF_AUTH_D1_ID");
  let doNamespaceId: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if (arg === "--days") {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 1 || val > 30) {
        console.error("Invalid --days value (expected integer 1..30).");
        process.exit(2);
      }
      days = val;
    } else if (arg === "--daily") {
      daily = true;
    } else if (arg === "--no-daily") {
      daily = false;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--only") {
      const raw = argv[++i] ?? "";
      const picked = new Set<Section>();
      for (const part of raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (part === "users" || part === "do" || part === "traffic") {
          picked.add(part);
        } else {
          console.error(`Unknown --only section '${part}' (expected users, do, traffic).`);
          process.exit(2);
        }
      }
      if (picked.size === 0) {
        console.error("--only requires at least one of: users, do, traffic.");
        process.exit(2);
      }
      sections = picked;
    } else if (arg === "--worker") {
      const val = argv[++i]?.trim();
      if (!val) {
        console.error("Missing value for --worker.");
        process.exit(2);
      }
      worker = val;
    } else if (arg === "--domain") {
      const val = argv[++i]?.trim().toLowerCase();
      if (!val) {
        console.error("Missing value for --domain.");
        process.exit(2);
      }
      domain = val.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    } else if (arg === "--account") {
      const val = argv[++i]?.trim();
      if (!val || !HEX_OR_UUID_RE.test(val)) {
        console.error("Invalid --account tag.");
        process.exit(2);
      }
      accountId = val;
    } else if (arg === "--db") {
      const val = argv[++i]?.trim();
      if (!val || !HEX_OR_UUID_RE.test(val)) {
        console.error("Invalid --db UUID.");
        process.exit(2);
      }
      dbId = val;
    } else if (arg === "--do-namespace") {
      const val = argv[++i]?.trim();
      if (!val || !HEX_OR_UUID_RE.test(val)) {
        console.error("Invalid --do-namespace ID.");
        process.exit(2);
      }
      doNamespaceId = val;
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }

  return { days, daily, json, sections, worker, domain, accountId, dbId, doNamespaceId };
}

function resolveCfBin(): string {
  const localCf = resolve(ROOT, "node_modules/.bin/cf");
  return existsSync(localCf) ? localCf : "cf";
}

function runCf(cfBin: string, args: string[], timeoutMs = CLI_TIMEOUT_MS): Promise<CmdResult> {
  const t0 = performance.now();
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn(cfBin, ["-q", ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", CI: "1" },
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        resolvePromise({
          ok: false,
          code: null,
          stdout,
          stderr: `${stderr}\nTimed out after ${timeoutMs}ms`.trim(),
          ms: Math.round(performance.now() - t0),
          notFound: false,
        });
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          ok: false,
          code: null,
          stdout,
          stderr: err.message,
          ms: Math.round(performance.now() - t0),
          notFound: err.code === "ENOENT",
        });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          ok: code === 0,
          code,
          stdout,
          stderr,
          ms: Math.round(performance.now() - t0),
          notFound: false,
        });
      }
    });
  });
}

function extractJson<T>(raw: string): T | null {
  const startObj = raw.indexOf("{");
  const startArr = raw.indexOf("[");
  const start =
    startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
  if (start === -1) return null;
  const open = raw[start];
  const close = open === "[" ? "]" : "}";
  const end = raw.lastIndexOf(close);
  if (end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

function assertSafeId(id: string, label: string): string {
  if (!HEX_OR_UUID_RE.test(id)) {
    throw new Error(`Unsafe ${label} identifier: ${id}`);
  }
  return id;
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function fmtDurationSec(sec: number): string {
  if (sec >= 86_400) return `${(sec / 86_400).toFixed(1)}d`;
  if (sec >= 3_600) return `${(sec / 3_600).toFixed(1)}h`;
  if (sec >= 60) return `${(sec / 60).toFixed(1)}m`;
  return `${sec.toFixed(1)}s`;
}

function fmtCpuMs(ms: number): string {
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${ms.toFixed(1)}ms`;
}

function parseSqlTimestampMs(ts: string): number {
  const iso = ts.includes("T") ? ts : `${ts.replace(" ", "T")}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface CfWorkerBinding {
  name?: string;
  type?: string;
  database_id?: string;
  id?: string;
  namespace_id?: string;
  class_name?: string;
  text?: string;
}

interface CfWorkerVersion {
  bindings?: CfWorkerBinding[];
}

interface CfAccount {
  id: string;
  name?: string;
}

interface CfZone {
  id: string;
  name: string;
  activated_on?: string | null;
  account?: { id?: string };
}

interface CfRumSite {
  site_tag: string;
  host?: string;
  ruleset?: { zone_name?: string; zone_tag?: string; enabled?: boolean };
}

interface CfDoNamespace {
  id: string;
  script?: string;
  class?: string;
  name?: string;
}

interface CfSqlResult<T> {
  data?: T[];
  rows?: number;
  rows_before_limit_at_least?: number;
  statistics?: {
    abr_multiplier?: number;
    elapsed_ms?: number;
  };
}

interface CfD1QueryResponse<T> {
  results?: T[];
  success?: boolean;
}

async function discoverResources(cfBin: string, opts: CliOptions): Promise<{ ok: boolean; error?: string; discovery: DiscoveryResult }> {
  const notes: string[] = [];
  let accountId = opts.accountId;
  let dbId = opts.dbId;
  let doNamespaceId = opts.doNamespaceId;
  let domain = opts.domain;
  let zoneId: string | null = null;
  let zoneActivatedOn: string | null = null;
  let rumSiteTag: string | null = null;

  const needVersion = !dbId || !doNamespaceId || !domain;
  const needAccount = !accountId && (opts.sections.has("do") || opts.sections.has("traffic"));

  const [verRes, acctRes] = await Promise.all([
    needVersion
      ? runCf(cfBin, ["workers", "versions", "list", "--worker", opts.worker, "--per-page", "1"])
      : Promise.resolve(null),
    needAccount ? runCf(cfBin, ["accounts", "list"]) : Promise.resolve(null),
  ]);

  for (const res of [verRes, acctRes]) {
    if (!res) continue;
    if (res.notFound) {
      return {
        ok: false,
        error: "cf CLI not found (run bun install or install cf).",
        discovery: { worker: opts.worker, accountId, dbId, doNamespaceId, domain, zoneId, zoneActivatedOn, rumSiteTag, notes },
      };
    }
    const combined = `${res.stderr} ${res.stdout}`;
    if (!res.ok && /auth|login|token|unauthorized|401/i.test(combined)) {
      return {
        ok: false,
        error: "cf CLI is not authenticated (run `cf auth login`).",
        discovery: { worker: opts.worker, accountId, dbId, doNamespaceId, domain, zoneId, zoneActivatedOn, rumSiteTag, notes },
      };
    }
  }

  if (verRes?.ok) {
    const versions = extractJson<CfWorkerVersion[]>(verRes.stdout);
    const bindings = versions?.[0]?.bindings ?? [];
    for (const b of bindings) {
      if (!dbId && b.type === "d1" && (b.name === "DB" || !dbId)) {
        dbId = b.database_id ?? b.id ?? null;
      }
      if (!doNamespaceId && b.type === "durable_object_namespace" && (b.name === "USER_LEAFS" || b.class_name === "UserLeafDO")) {
        doNamespaceId = b.namespace_id ?? null;
      }
      if (!domain && b.type === "plain_text" && b.name === "EMAIL_INGEST_DOMAIN" && b.text) {
        domain = b.text.trim().toLowerCase();
      }
    }
  } else if (verRes) {
    notes.push(`Could not inspect Worker '${opts.worker}' bindings (pass --db / --do-namespace / --domain if needed).`);
  }

  if (!accountId && acctRes?.ok) {
    const accounts = extractJson<CfAccount[]>(acctRes.stdout) ?? [];
    if (accounts.length === 1) {
      accountId = accounts[0]!.id;
    } else if (accounts.length > 1) {
      notes.push(`Multiple Cloudflare accounts found (${accounts.length}); pass --account <id> or set CLOUDFLARE_ACCOUNT_ID.`);
    }
  }

  // Fallback DO namespace discovery + Zone/RUM discovery in parallel.
  const [nsRes, zoneRes, rumRes] = await Promise.all([
    opts.sections.has("do") && !doNamespaceId
      ? runCf(cfBin, ["durable-objects", "namespaces", "list"])
      : Promise.resolve(null),
    opts.sections.has("traffic") && domain
      ? runCf(cfBin, ["zones", "list", "--name", domain])
      : Promise.resolve(null),
    opts.sections.has("traffic") && domain
      ? runCf(cfBin, ["rum", "site-info", "list"])
      : Promise.resolve(null),
  ]);

  if (!doNamespaceId && nsRes?.ok) {
    const list = extractJson<CfDoNamespace[]>(nsRes.stdout) ?? [];
    const match = list.find((n) => n.script === opts.worker && n.class === "UserLeafDO")
      ?? list.find((n) => n.script === opts.worker);
    if (match) doNamespaceId = match.id;
  }

  if (zoneRes?.ok && domain) {
    const zones = extractJson<CfZone[]>(zoneRes.stdout) ?? [];
    const match = zones.find((z) => z.name.toLowerCase() === domain) ?? zones[0];
    if (match) {
      zoneId = match.id;
      zoneActivatedOn = match.activated_on ?? null;
      if (!accountId && match.account?.id) accountId = match.account.id;
    }
  }

  if (rumRes?.ok && domain) {
    const sites = extractJson<CfRumSite[]>(rumRes.stdout) ?? [];
    const match = sites.find((s) => s.ruleset?.zone_name?.toLowerCase() === domain)
      ?? sites.find((s) => s.host?.toLowerCase() === domain);
    if (match) rumSiteTag = match.site_tag;
  }

  return {
    ok: true,
    discovery: {
      worker: opts.worker,
      accountId,
      dbId,
      doNamespaceId,
      domain,
      zoneId,
      zoneActivatedOn,
      rumSiteTag,
      notes,
    },
  };
}

async function queryD1<T>(cfBin: string, dbId: string, sql: string): Promise<{ ok: boolean; rows: T[]; error?: string }> {
  const safeDb = assertSafeId(dbId, "D1 database");
  const res = await runCf(cfBin, ["d1", "query", safeDb, "--sql", sql]);
  if (!res.ok) {
    return { ok: false, rows: [], error: (res.stderr || res.stdout).trim().slice(0, 240) };
  }
  const parsed = extractJson<CfD1QueryResponse<T>[]>(res.stdout);
  const first = parsed?.[0];
  if (!first || first.success === false) {
    return { ok: false, rows: [], error: "Unexpected D1 query response." };
  }
  return { ok: true, rows: first.results ?? [] };
}

async function fetchUsersReport(cfBin: string, dbId: string | null): Promise<UsersReport> {
  if (!dbId) {
    return { status: "skip", detail: "No D1 DB binding discovered (pass --db or set INTERLEAF_AUTH_D1_ID)." };
  }

  const [tablesRes, colsRes] = await Promise.all([
    queryD1<{ name: string }>(cfBin, dbId, "SELECT name FROM sqlite_master WHERE type='table';"),
    queryD1<{ name: string }>(cfBin, dbId, "PRAGMA table_info(users);"),
  ]);

  if (!tablesRes.ok) {
    return { status: "error", dbId, detail: tablesRes.error ?? "Failed to inspect D1 schema." };
  }

  const tables = new Set(tablesRes.rows.map((r) => r.name));
  if (!tables.has("users")) {
    return { status: "skip", dbId, detail: "D1 database has no `users` table." };
  }

  const userCols = new Set(colsRes.rows.map((r) => r.name));
  const hasEmailCol = userCols.has("email");
  const hasAppleCol = userCols.has("apple_sub");
  const hasGoogleCol = userCols.has("google_sub");
  const hasPasskeys = tables.has("passkeys");
  const hasProfiles = tables.has("user_profiles");
  const hasSshKeys = tables.has("ssh_keys");
  const hasCircles = tables.has("reading_circles") && tables.has("reading_circle_members");

  const emailExpr = hasEmailCol ? "CASE WHEN email IS NOT NULL THEN 1 ELSE 0 END" : "0";
  const appleExpr = hasAppleCol ? "CASE WHEN apple_sub IS NOT NULL THEN 1 ELSE 0 END" : "0";
  const googleExpr = hasGoogleCol ? "CASE WHEN google_sub IS NOT NULL THEN 1 ELSE 0 END" : "0";

  const countSql = `SELECT
    (SELECT COUNT(*) FROM users) AS users_total,
    (SELECT SUM(${emailExpr}) FROM users) AS with_email,
    (SELECT SUM(${appleExpr}) FROM users) AS with_apple,
    (SELECT SUM(${googleExpr}) FROM users) AS with_google,
    (SELECT SUM(CASE WHEN (${emailExpr}) = 0 AND (${appleExpr}) = 0 AND (${googleExpr}) = 0 THEN 1 ELSE 0 END) FROM users) AS passkey_only,
    ${hasPasskeys ? "(SELECT COUNT(*) FROM passkeys)" : "0"} AS passkeys_total,
    ${hasPasskeys ? "(SELECT COUNT(DISTINCT user_id) FROM passkeys)" : "0"} AS users_with_passkey,
    ${hasProfiles ? "(SELECT COUNT(*) FROM user_profiles)" : "NULL"} AS user_profiles_total,
    ${hasSshKeys ? "(SELECT COUNT(*) FROM ssh_keys)" : "NULL"} AS ssh_keys_total,
    ${hasCircles ? "(SELECT COUNT(*) FROM reading_circles)" : "NULL"} AS reading_circles_total,
    ${hasCircles ? "(SELECT COUNT(DISTINCT user_id) FROM reading_circle_members)" : "NULL"} AS users_in_circles;`;

  const rowsSql = `SELECT
    datetime(created_at/1000, 'unixepoch') AS created_utc,
    ${emailExpr} AS has_email,
    ${appleExpr} AS has_apple,
    ${googleExpr} AS has_google,
    ${hasPasskeys ? "(SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id)" : "0"} AS passkeys,
    ${hasProfiles ? "(SELECT COUNT(*) FROM user_profiles pr WHERE pr.user_id = u.id)" : "NULL"} AS has_profile,
    ${hasCircles ? "(SELECT COUNT(*) FROM reading_circle_members rcm WHERE rcm.user_id = u.id)" : "NULL"} AS circles
  FROM users u
  ORDER BY created_at ASC
  LIMIT 50;`;

  const [totalsRes, rowsRes] = await Promise.all([
    queryD1<Record<string, number | null>>(cfBin, dbId, countSql),
    queryD1<Record<string, string | number | null>>(cfBin, dbId, rowsSql),
  ]);

  if (!totalsRes.ok) {
    return { status: "error", dbId, detail: totalsRes.error ?? "Failed to query D1 user totals." };
  }

  const t = totalsRes.rows[0] ?? {};
  const accounts: UserRowAnonymized[] = rowsRes.ok
    ? rowsRes.rows.map((r) => ({
        createdUtc: String(r.created_utc ?? "?"),
        hasEmail: Number(r.has_email ?? 0) > 0,
        hasApple: Number(r.has_apple ?? 0) > 0,
        hasGoogle: Number(r.has_google ?? 0) > 0,
        passkeys: Number(r.passkeys ?? 0),
        hasProfile: r.has_profile === null || r.has_profile === undefined ? null : Number(r.has_profile) > 0,
        circles: r.circles === null || r.circles === undefined ? null : Number(r.circles),
      }))
    : [];

  return {
    status: "ok",
    dbId,
    totals: {
      users: Number(t.users_total ?? 0),
      withEmail: Number(t.with_email ?? 0),
      withApple: Number(t.with_apple ?? 0),
      withGoogle: Number(t.with_google ?? 0),
      passkeyOnly: Number(t.passkey_only ?? 0),
      passkeys: Number(t.passkeys_total ?? 0),
      usersWithPasskey: Number(t.users_with_passkey ?? 0),
      userProfiles: t.user_profiles_total === null || t.user_profiles_total === undefined ? null : Number(t.user_profiles_total),
      sshKeys: t.ssh_keys_total === null || t.ssh_keys_total === undefined ? null : Number(t.ssh_keys_total),
      readingCircles: t.reading_circles_total === null || t.reading_circles_total === undefined ? null : Number(t.reading_circles_total),
      usersInCircles: t.users_in_circles === null || t.users_in_circles === undefined ? null : Number(t.users_in_circles),
    },
    accounts,
  };
}

async function listAllDoObjects(cfBin: string, namespaceId: string): Promise<{ ok: boolean; total: number; stored: number; error?: string }> {
  const safeNs = assertSafeId(namespaceId, "DO namespace");
  let cursor: string | null = null;
  let total = 0;
  let stored = 0;

  for (let page = 0; page < 20; page++) {
    const args = ["durable-objects", "namespaces", "objects", "list", "--id", safeNs, "--limit", "1000"];
    if (cursor) args.push("--cursor", cursor);
    const res = await runCf(cfBin, args);
    if (!res.ok) {
      return { ok: false, total, stored, error: (res.stderr || res.stdout).trim().slice(0, 240) };
    }
    const parsed = extractJson<
      Array<{ id: string; hasStoredData?: boolean }> | { result?: Array<{ id: string; hasStoredData?: boolean }>; result_info?: { cursors?: { after?: string } } }
    >(res.stdout);
    if (!parsed) {
      return { ok: false, total, stored, error: "Could not parse DO object listing." };
    }
    if (Array.isArray(parsed)) {
      total += parsed.length;
      stored += parsed.filter((o) => o.hasStoredData).length;
      break;
    }
    const rows = parsed.result ?? [];
    total += rows.length;
    stored += rows.filter((o) => o.hasStoredData).length;
    const nextCursor = parsed.result_info?.cursors?.after ?? null;
    if (!nextCursor || rows.length === 0) break;
    cursor = nextCursor;
  }

  return { ok: true, total, stored };
}

function classifyDo(o: {
  invocations: number;
  respBytes: number;
  avgRespBytes: number;
  activeDays: number;
  spanSec: number;
  hibernation: number;
  alarm: number;
}): DoProfile {
  if (o.invocations <= 1 || o.respBytes === 0) return "probe";
  if (o.spanSec <= 60 && o.activeDays === 1 && o.invocations <= 30 && o.alarm === 0) {
    return "ephemeral-test";
  }
  if (o.hibernation === 0 && o.alarm === 0 && o.avgRespBytes >= 16 && o.avgRespBytes <= 40) {
    return "auth-rejected";
  }
  if (o.hibernation > 0 || o.alarm > 0 || o.avgRespBytes >= 64) {
    return "active-sync";
  }
  return "other";
}

async function fetchDoReport(
  cfBin: string,
  accountId: string | null,
  namespaceId: string | null,
  days: number,
  includeDaily: boolean,
  timeSince: string,
  timeUntil: string,
): Promise<DoReport> {
  if (!namespaceId) {
    return { status: "skip", windowDays: days, detail: "No UserLeafDO namespace discovered (pass --do-namespace)." };
  }
  if (!accountId) {
    return { status: "skip", namespaceId, windowDays: days, detail: "No Cloudflare account tag available (pass --account or set CLOUDFLARE_ACCOUNT_ID)." };
  }

  const safeNs = assertSafeId(namespaceId, "DO namespace");
  const safeAcct = assertSafeId(accountId, "account");

  const summarySql = `SELECT objectId, invocationType, status, APPROX_MIN(timestamp) AS first_ts, APPROX_MAX(timestamp) AS last_ts, SUM(sampleInterval) AS invocations, SUM(cpuTimeUs * sampleInterval) AS cpu_us, SUM(wallTimeUs * sampleInterval) AS wall_us, SUM(responseBodyBytes * sampleInterval) AS resp_bytes FROM events.durableObjectsInvocations WHERE namespaceId = '${safeNs}' GROUP BY objectId, invocationType, status ORDER BY invocations DESC LIMIT 1000 FORMAT JSON`;
  const dailySql = `SELECT toDate(timestamp) AS day, objectId, invocationType, SUM(sampleInterval) AS inv, SUM(responseBodyBytes * sampleInterval) AS resp_bytes, SUM(cpuTimeUs * sampleInterval) AS cpu_us FROM events.durableObjectsInvocations WHERE namespaceId = '${safeNs}' GROUP BY day, objectId, invocationType ORDER BY day LIMIT 2000 FORMAT JSON`;

  const [listRes, summaryRes, dailyRes] = await Promise.all([
    listAllDoObjects(cfBin, safeNs),
    runCf(cfBin, ["sql", "query", summarySql, "--scope-account", safeAcct, "--time-since", timeSince, "--time-until", timeUntil]),
    runCf(cfBin, ["sql", "query", dailySql, "--scope-account", safeAcct, "--time-since", timeSince, "--time-until", timeUntil]),
  ]);

  if (!summaryRes.ok) {
    return {
      status: "error",
      namespaceId,
      windowDays: days,
      ...(listRes.ok ? { namespaceTotals: { totalObjects: listRes.total, storedDataObjects: listRes.stored } } : {}),
      detail: (summaryRes.stderr || summaryRes.stdout).trim().slice(0, 240),
    };
  }

  type SummaryRow = {
    objectId: string;
    invocationType: string;
    status: string;
    first_ts: string;
    last_ts: string;
    invocations: string | number;
    cpu_us: string | number;
    wall_us: string | number;
    resp_bytes: string | number;
  };
  type DailyRow = {
    day: string;
    objectId: string;
    invocationType: string;
    inv: string | number;
    resp_bytes: string | number;
    cpu_us: string | number;
  };

  const summaryParsed = extractJson<CfSqlResult<SummaryRow>>(summaryRes.stdout);
  const dailyParsed = dailyRes.ok ? extractJson<CfSqlResult<DailyRow>>(dailyRes.stdout) : null;
  const abrMultiplier = summaryParsed?.statistics?.abr_multiplier ?? null;

  // Aggregate daily series per DO.
  const dailyByObj = new Map<string, Map<string, DoDailyPoint>>();
  for (const r of dailyParsed?.data ?? []) {
    if (!dailyByObj.has(r.objectId)) dailyByObj.set(r.objectId, new Map());
    const perDay = dailyByObj.get(r.objectId)!;
    if (!perDay.has(r.day)) {
      perDay.set(r.day, { day: r.day, invocations: 0, respBytes: 0, cpuMs: 0, types: {} });
    }
    const p = perDay.get(r.day)!;
    const inv = Number(r.inv ?? 0);
    p.invocations += inv;
    p.respBytes += Number(r.resp_bytes ?? 0);
    p.cpuMs += Number(r.cpu_us ?? 0) / 1000;
    p.types[r.invocationType] = (p.types[r.invocationType] ?? 0) + inv;
  }

  // Aggregate summary metrics per DO.
  const objMap = new Map<
    string,
    {
      invocations: number;
      respBytes: number;
      cpuMs: number;
      wallSec: number;
      firstUtc: string;
      lastUtc: string;
      breakdown: Record<string, number>;
      hibernation: number;
      alarm: number;
    }
  >();

  for (const r of summaryParsed?.data ?? []) {
    if (!objMap.has(r.objectId)) {
      objMap.set(r.objectId, {
        invocations: 0,
        respBytes: 0,
        cpuMs: 0,
        wallSec: 0,
        firstUtc: r.first_ts,
        lastUtc: r.last_ts,
        breakdown: {},
        hibernation: 0,
        alarm: 0,
      });
    }
    const o = objMap.get(r.objectId)!;
    const inv = Number(r.invocations ?? 0);
    o.invocations += inv;
    o.respBytes += Number(r.resp_bytes ?? 0);
    o.cpuMs += Number(r.cpu_us ?? 0) / 1000;
    o.wallSec += Number(r.wall_us ?? 0) / 1_000_000;
    if (r.first_ts < o.firstUtc) o.firstUtc = r.first_ts;
    if (r.last_ts > o.lastUtc) o.lastUtc = r.last_ts;
    const key = `${r.invocationType}/${r.status}`;
    o.breakdown[key] = (o.breakdown[key] ?? 0) + inv;
    if (r.invocationType === "hibernation") o.hibernation += inv;
    if (r.invocationType === "alarm") o.alarm += inv;
  }

  const profileCounts: Record<DoProfile, number> = {
    "active-sync": 0,
    "auth-rejected": 0,
    "ephemeral-test": 0,
    probe: 0,
    other: 0,
  };

  const objects: DoObjectSummary[] = [];
  for (const [id, o] of [...objMap.entries()].sort((a, b) => b[1].invocations - a[1].invocations)) {
    const dailySeries = [...(dailyByObj.get(id)?.values() ?? [])].sort((a, b) => a.day.localeCompare(b.day));
    const activeDays = dailySeries.length > 0 ? dailySeries.length : 1;
    const spanSec = Math.max(0, Math.round((parseSqlTimestampMs(o.lastUtc) - parseSqlTimestampMs(o.firstUtc)) / 1000));
    const avgRespBytes = o.invocations > 0 ? Math.round(o.respBytes / o.invocations) : 0;
    const inferredProfile = classifyDo({
      invocations: o.invocations,
      respBytes: o.respBytes,
      avgRespBytes,
      activeDays,
      spanSec,
      hibernation: o.hibernation,
      alarm: o.alarm,
    });
    profileCounts[inferredProfile]++;

    objects.push({
      prefix: id.slice(0, 8),
      invocations: o.invocations,
      respBytes: Math.round(o.respBytes),
      avgRespBytes,
      cpuMs: Number(o.cpuMs.toFixed(1)),
      wallSec: Number(o.wallSec.toFixed(1)),
      activeDays,
      firstUtc: o.firstUtc,
      lastUtc: o.lastUtc,
      spanSec,
      breakdown: o.breakdown,
      inferredProfile,
      ...(includeDaily ? { daily: dailySeries } : {}),
    });
  }

  return {
    status: "ok",
    namespaceId,
    windowDays: days,
    abrMultiplier,
    ...(listRes.ok ? { namespaceTotals: { totalObjects: listRes.total, storedDataObjects: listRes.stored } } : {}),
    activeInWindow: objects.length,
    profileCounts,
    objects,
  };
}

async function fetchTrafficReport(
  cfBin: string,
  discovery: DiscoveryResult,
  days: number,
  timeSince: string,
  timeUntil: string,
): Promise<TrafficReport> {
  if (!discovery.domain) {
    return {
      status: "skip",
      windowDays: days,
      detail: "No custom domain configured (pass --domain <host> or set INTERLEAF_DOMAINS).",
    };
  }
  if (!discovery.zoneId && !discovery.rumSiteTag) {
    return {
      status: "skip",
      domain: discovery.domain,
      windowDays: days,
      detail: `No Cloudflare zone or Web Analytics site found for '${discovery.domain}'.`,
    };
  }

  const safeAcct = discovery.accountId ? assertSafeId(discovery.accountId, "account") : null;
  const safeZone = discovery.zoneId ? assertSafeId(discovery.zoneId, "zone") : null;
  const safeSiteTag = discovery.rumSiteTag ? assertSafeId(discovery.rumSiteTag, "RUM site_tag") : null;

  // High-cardinality GROUP BY keeps Cloudflare ABR at 1x for exact human pageload counts.
  const rumSql = safeSiteTag
    ? `SELECT clientCountryCode, deviceType, userAgentOs, userAgentBrowser, COUNT() AS raw, SUM(sampleInterval) AS est_loads FROM events.rumPageloadEvents WHERE siteTag = '${safeSiteTag}' AND bot = 0 GROUP BY clientCountryCode, deviceType, userAgentOs, userAgentBrowser ORDER BY est_loads DESC LIMIT 500 FORMAT JSON`
    : null;

  // Omit zoneTag from WHERE because --scope-zone injects the tenancy predicate automatically.
  const httpSql = safeZone
    ? `SELECT toDate(timestamp) AS day, SUM(sampleInterval) AS total_reqs, SUM(CASE WHEN verifiedBotCategory = '' AND clientRequestPath IN ('/', '/read', '/app', '/landing') AND edgeResponseStatus = 200 THEN sampleInterval ELSE 0 END) AS html_200_non_bot, SUM(CASE WHEN clientRequestPath LIKE '/api/%' OR clientRequestPath LIKE '/v1/%' THEN sampleInterval ELSE 0 END) AS api_reqs FROM events.httpRequests GROUP BY day ORDER BY day LIMIT 100 FORMAT JSON`
    : null;

  const [rumRes, httpRes] = await Promise.all([
    rumSql && safeAcct
      ? runCf(cfBin, ["sql", "query", rumSql, "--scope-account", safeAcct, "--time-since", timeSince, "--time-until", timeUntil])
      : Promise.resolve(null),
    httpSql && safeZone
      ? runCf(cfBin, ["sql", "query", httpSql, "--scope-zone", safeZone, "--time-since", timeSince, "--time-until", timeUntil])
      : Promise.resolve(null),
  ]);

  let rum: TrafficReport["rum"];
  if (!rumSql || !safeAcct) {
    rum = {
      status: "skip",
      detail: "No Web Analytics (RUM) site configured for this domain.",
      abrMultiplier: null,
      humanPageloads: 0,
      distinctTuples: 0,
      countryCount: 0,
      topCountries: [],
    };
  } else if (!rumRes?.ok) {
    rum = {
      status: "error",
      siteTag: safeSiteTag ?? undefined,
      detail: (rumRes?.stderr || rumRes?.stdout || "RUM query failed").trim().slice(0, 200),
      abrMultiplier: null,
      humanPageloads: 0,
      distinctTuples: 0,
      countryCount: 0,
      topCountries: [],
    };
  } else {
    type RumRow = { clientCountryCode: string; raw: string | number; est_loads: string | number };
    const parsed = extractJson<CfSqlResult<RumRow>>(rumRes.stdout);
    const abr = parsed?.statistics?.abr_multiplier ?? null;
    const rows = parsed?.data ?? [];
    const byCountry = new Map<string, number>();
    let total = 0;
    for (const r of rows) {
      // When abr === 1, raw === est_loads (exact). Under ABR > 1, use raw to avoid abr^2 inflation.
      const n = abr && abr > 1 ? Number(r.raw ?? 0) : Number(r.est_loads ?? 0);
      total += n;
      byCountry.set(r.clientCountryCode || "?", (byCountry.get(r.clientCountryCode || "?") ?? 0) + n);
    }
    const topCountries = [...byCountry.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([country, pageloads]) => ({ country, pageloads }));

    rum = {
      status: "ok",
      siteTag: safeSiteTag ?? undefined,
      abrMultiplier: abr,
      humanPageloads: total,
      distinctTuples: rows.length,
      countryCount: byCountry.size,
      topCountries,
    };
  }

  let http: TrafficReport["http"];
  if (!httpSql || !safeZone) {
    http = {
      status: "skip",
      detail: "No Cloudflare zone found for this domain.",
      abrMultiplier: null,
      totalRequests: 0,
      html200NonVerifiedBot: 0,
      apiRequests: 0,
      daily: [],
    };
  } else if (!httpRes?.ok) {
    http = {
      status: "error",
      detail: (httpRes?.stderr || httpRes?.stdout || "HTTP analytics query failed").trim().slice(0, 200),
      abrMultiplier: null,
      totalRequests: 0,
      html200NonVerifiedBot: 0,
      apiRequests: 0,
      daily: [],
    };
  } else {
    type HttpRow = {
      day: string;
      total_reqs: string | number;
      html_200_non_bot: string | number;
      api_reqs: string | number;
    };
    const parsed = extractJson<CfSqlResult<HttpRow>>(httpRes.stdout);
    const daily = (parsed?.data ?? []).map((r) => ({
      day: r.day,
      totalRequests: Number(r.total_reqs ?? 0),
      html200NonVerifiedBot: Number(r.html_200_non_bot ?? 0),
      apiRequests: Number(r.api_reqs ?? 0),
    }));
    http = {
      status: "ok",
      abrMultiplier: parsed?.statistics?.abr_multiplier ?? null,
      totalRequests: daily.reduce((s, d) => s + d.totalRequests, 0),
      html200NonVerifiedBot: daily.reduce((s, d) => s + d.html200NonVerifiedBot, 0),
      apiRequests: daily.reduce((s, d) => s + d.apiRequests, 0),
      daily,
    };
  }

  return {
    status: "ok",
    domain: discovery.domain,
    zoneId: safeZone ?? undefined,
    zoneActivatedOn: discovery.zoneActivatedOn,
    windowDays: days,
    rum,
    http,
  };
}

function renderMarkdown(
  generatedAt: string,
  elapsedMs: number,
  opts: CliOptions,
  discovery: DiscoveryResult,
  users: UsersReport | null,
  doReport: DoReport | null,
  traffic: TrafficReport | null,
): void {
  console.log(`# Interleaf Usage — ${generatedAt} (worker: ${discovery.worker}, window: ${opts.days}d)`);
  for (const note of discovery.notes) {
    console.log(`  [note] ${note}`);
  }

  if (users) {
    console.log("\n## Accounts (D1 auth directory, zero PII)");
    if (users.status !== "ok" || !users.totals) {
      console.log(`  [${users.status}] ${users.detail ?? "unavailable"}`);
    } else {
      const t = users.totals;
      const extras: string[] = [];
      if (t.userProfiles !== null) extras.push(`profiles=${fmtNum(t.userProfiles)}`);
      if (t.readingCircles !== null) extras.push(`circles=${fmtNum(t.readingCircles)} (${fmtNum(t.usersInCircles ?? 0)} members)`);
      if (t.sshKeys !== null && t.sshKeys > 0) extras.push(`sshKeys=${fmtNum(t.sshKeys)}`);
      console.log(
        `  total=${fmtNum(t.users)}  email=${fmtNum(t.withEmail)}  apple=${fmtNum(t.withApple)}  google=${fmtNum(t.withGoogle)}  passkeyOnly=${fmtNum(t.passkeyOnly)}  passkeys=${fmtNum(t.passkeys)} (${fmtNum(t.usersWithPasskey)} users)${extras.length > 0 ? `  ${extras.join("  ")}` : ""}`,
      );
      if (users.accounts && users.accounts.length > 0) {
        console.log("  created (UTC)        auth                 passkeys  extras");
        for (const a of users.accounts) {
          const methods = [
            a.hasEmail ? "email" : null,
            a.hasApple ? "apple" : null,
            a.hasGoogle ? "google" : null,
          ].filter(Boolean);
          const methodStr = methods.length > 0 ? methods.join("+") : "passkey-only";
          const ex: string[] = [];
          if (a.hasProfile) ex.push("profile");
          if (a.circles && a.circles > 0) ex.push(`${a.circles} circle`);
          console.log(
            `  ${a.createdUtc.padEnd(20)} ${methodStr.padEnd(20)} ${String(a.passkeys).padStart(8)}  ${ex.join(", ") || "-"}`,
          );
        }
      }
    }
  }

  if (doReport) {
    const abrNote =
      doReport.abrMultiplier === 1
        ? "exact, abr=1x"
        : doReport.abrMultiplier
          ? `sampled, abr=${doReport.abrMultiplier}x`
          : "abr=unknown";
    console.log(`\n## Durable Objects (UserLeafDO, last ${doReport.windowDays}d, ${abrNote})`);
    if (doReport.status !== "ok") {
      console.log(`  [${doReport.status}] ${doReport.detail ?? "unavailable"}`);
    } else {
      const ns = doReport.namespaceTotals;
      const pc = doReport.profileCounts!;
      console.log(
        `  namespace=${ns ? `${fmtNum(ns.totalObjects)} total (${fmtNum(ns.storedDataObjects)} with stored data)` : "?"}  active(${doReport.windowDays}d)=${fmtNum(doReport.activeInWindow ?? 0)}`,
      );
      console.log(
        `  inferred profiles: active-sync=${pc["active-sync"]}  auth-rejected=${pc["auth-rejected"]}  ephemeral-test=${pc["ephemeral-test"]}  probe=${pc.probe}${pc.other > 0 ? `  other=${pc.other}` : ""}`,
      );

      const objs = doReport.objects ?? [];
      if (objs.length > 0) {
        // Show all non-ephemeral DOs individually; collapse ephemeral test runs if there are >3.
        const mainObjs = objs.filter((o) => o.inferredProfile !== "ephemeral-test");
        const ephemeralObjs = objs.filter((o) => o.inferredProfile === "ephemeral-test");
        const showObjs = ephemeralObjs.length <= 3 ? objs : mainObjs;

        console.log("\n  DO prefix  profile (inferred)  inv       resp       avg/req  cpu      wall     days  span (UTC)");
        for (const o of showObjs) {
          const span = `${o.firstUtc.slice(5, 16)}..${o.lastUtc.slice(5, 16)}`;
          console.log(
            `  ${o.prefix.padEnd(10)} ${o.inferredProfile.padEnd(19)} ${fmtNum(o.invocations).padStart(7)}  ${fmtBytes(o.respBytes).padStart(9)}  ${fmtBytes(o.avgRespBytes).padStart(7)}  ${fmtCpuMs(o.cpuMs).padStart(7)}  ${fmtDurationSec(o.wallSec).padStart(7)}  ${String(o.activeDays).padStart(4)}  ${span}`,
          );
          const typesStr = Object.entries(o.breakdown)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${k}=${fmtNum(v)}`)
            .join(", ");
          console.log(`             types: ${typesStr}`);

          if (opts.daily && o.daily && o.daily.length > 0) {
            for (const d of o.daily) {
              const tStr = Object.entries(d.types)
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => `${k}=${fmtNum(v)}`)
                .join(" ");
              console.log(
                `               ${d.day}: ${fmtNum(d.invocations).padStart(5)} inv  ${fmtBytes(d.respBytes).padStart(9)}  ${fmtCpuMs(d.cpuMs).padStart(7)}  (${tStr})`,
              );
            }
          }
        }

        if (ephemeralObjs.length > 3) {
          const minInv = Math.min(...ephemeralObjs.map((o) => o.invocations));
          const maxInv = Math.max(...ephemeralObjs.map((o) => o.invocations));
          const firstDay = ephemeralObjs.map((o) => o.firstUtc.slice(0, 10)).sort()[0];
          const lastDay = ephemeralObjs.map((o) => o.lastUtc.slice(0, 10)).sort().at(-1);
          console.log(
            `  (${ephemeralObjs.length} ephemeral-test DOs collapsed: ${minInv}..${maxInv} inv each, <=60s lifespan, ${firstDay}..${lastDay})`,
          );
        }
      }
      if (ns && ns.totalObjects > (doReport.activeInWindow ?? 0) && opts.days < 30) {
        console.log(
          `  tip: ${ns.totalObjects - (doReport.activeInWindow ?? 0)} namespace DO(s) had no activity in the last ${opts.days}d (re-run with --days 30).`,
        );
      }
    }
  }

  if (traffic) {
    console.log(`\n## Anonymous Edge & Web Analytics (${traffic.domain ?? "none"}, last ${traffic.windowDays}d)`);
    if (traffic.status !== "ok") {
      console.log(`  [${traffic.status}] ${traffic.detail ?? "unavailable"}`);
    } else {
      if (traffic.rum) {
        if (traffic.rum.status !== "ok") {
          console.log(`  RUM:  [${traffic.rum.status}] ${traffic.rum.detail ?? "unavailable"}`);
        } else {
          const abrTag =
            traffic.rum.abrMultiplier === 1
              ? "exact, abr=1x"
              : `sampled, abr=${traffic.rum.abrMultiplier ?? "?"}x`;
          const topC = traffic.rum.topCountries.map((c) => `${c.country}:${fmtNum(c.pageloads)}`).join(" ");
          console.log(
            `  RUM:  ${fmtNum(traffic.rum.humanPageloads)} human pageloads (${abrTag})  countries=${traffic.rum.countryCount}  device/OS/browser tuples=${traffic.rum.distinctTuples}`,
          );
          if (topC) console.log(`        top countries: ${topC}`);
        }
      }
      if (traffic.http) {
        if (traffic.http.status !== "ok") {
          console.log(`  HTTP: [${traffic.http.status}] ${traffic.http.detail ?? "unavailable"}`);
        } else {
          const abrTag =
            traffic.http.abrMultiplier === 1
              ? "exact, abr=1x"
              : `sampled, abr=${traffic.http.abrMultiplier ?? "?"}x`;
          console.log(
            `  HTTP: ${fmtNum(traffic.http.totalRequests)} total reqs  ${fmtNum(traffic.http.html200NonVerifiedBot)} non-bot HTML 200 (/,/read,/app,/landing)  ${fmtNum(traffic.http.apiRequests)} API reqs (${abrTag})`,
          );
          if (opts.daily && traffic.http.daily.length > 0) {
            for (const d of traffic.http.daily) {
              console.log(
                `        ${d.day}: total=${fmtNum(d.totalRequests).padStart(6)}  html200=${fmtNum(d.html200NonVerifiedBot).padStart(4)}  api=${fmtNum(d.apiRequests).padStart(4)}`,
              );
            }
          }
        }
      }
    }
  }

  console.log(`\nCompleted in ${(elapsedMs / 1000).toFixed(1)}s (read-only; profiles are heuristic inferences).`);
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const opts = parseArgs(process.argv.slice(2));
  const cfBin = resolveCfBin();

  const disc = await discoverResources(cfBin, opts);
  if (!disc.ok) {
    if (opts.json) {
      console.log(JSON.stringify({ status: "error", error: disc.error }, null, 2));
    } else {
      console.error(`Error: ${disc.error}`);
    }
    process.exit(1);
  }

  const now = new Date();
  const since = new Date(now.getTime() - opts.days * 86_400_000);
  const timeSince = since.toISOString().replace(/\.\d{3}Z$/, "Z");
  const timeUntil = now.toISOString().replace(/\.\d{3}Z$/, "Z");

  const [users, doReport, traffic] = await Promise.all([
    opts.sections.has("users") ? fetchUsersReport(cfBin, disc.discovery.dbId) : Promise.resolve(null),
    opts.sections.has("do")
      ? fetchDoReport(
          cfBin,
          disc.discovery.accountId,
          disc.discovery.doNamespaceId,
          opts.days,
          opts.daily,
          timeSince,
          timeUntil,
        )
      : Promise.resolve(null),
    opts.sections.has("traffic")
      ? fetchTrafficReport(cfBin, disc.discovery, opts.days, timeSince, timeUntil)
      : Promise.resolve(null),
  ]);

  const elapsedMs = Math.round(performance.now() - t0);
  const generatedAt = now.toISOString();

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          generatedAt,
          elapsedMs,
          windowDays: opts.days,
          timeSince,
          timeUntil,
          discovery: {
            worker: disc.discovery.worker,
            domain: disc.discovery.domain,
            hasDb: Boolean(disc.discovery.dbId),
            hasDoNamespace: Boolean(disc.discovery.doNamespaceId),
            hasZone: Boolean(disc.discovery.zoneId),
            hasRum: Boolean(disc.discovery.rumSiteTag),
            notes: disc.discovery.notes,
          },
          ...(users ? { users } : {}),
          ...(doReport ? { durableObjects: doReport } : {}),
          ...(traffic ? { traffic } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    renderMarkdown(generatedAt, elapsedMs, opts, disc.discovery, users, doReport, traffic);
  }
}

await main();
