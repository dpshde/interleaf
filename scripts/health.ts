#!/usr/bin/env bun
/**
 * Read-only Interleaf health snapshot for humans and AI agents.
 *
 * Fans out in parallel across:
 *   - Local git trunk parity (read-only)
 *   - Live production HTTP endpoints & config flags (interleaf.bible, account.route.bible)
 *   - Cloudflare Worker deployments & 24h observability telemetry (via `cf`, optional)
 *   - GitHub CI & latest release status (via `gh`, optional)
 *
 * Zero stored files, zero extra secrets, zero external packages.
 *
 * Usage:
 *   mise run health
 *   mise run health -- --json
 *   mise run health -- --hours 6 --origin https://interleaf.bible
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

type Status = "ok" | "warn" | "fail" | "skip";

interface CheckItem {
  section: "repo" | "edge" | "cloudflare" | "github";
  name: string;
  status: Status;
  detail: string;
  ms?: number;
  data?: Record<string, unknown>;
}

const ROOT = resolve(import.meta.dirname, "..");
const DEFAULT_ORIGIN = "https://interleaf.bible";
const ACCOUNT_ORIGIN = "https://account.route.bible";
const WORKER_NAME = "interleaf";
const HTTP_TIMEOUT_MS = 8_000;
const CLI_TIMEOUT_MS = 15_000;

function printHelp(): void {
  console.log(`Usage: bun run scripts/health.ts [options]

Read-only health snapshot for Interleaf (edge, Cloudflare, CI, repo).

Options:
  --json             Output machine-readable JSON instead of plain-text Markdown
  --hours <N>        Cloudflare observability lookback window in hours (default: 24)
  --origin <url>     Primary edge origin to probe (default: ${DEFAULT_ORIGIN})
  -h, --help         Show this help`);
}

function parseArgs(argv: string[]): { json: boolean; hours: number; origin: string } {
  let json = false;
  let hours = 24;
  let origin = DEFAULT_ORIGIN;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--hours") {
      const next = Number(argv[++i]);
      if (!Number.isFinite(next) || next <= 0 || next > 168) {
        console.error("Invalid --hours value (expected 1..168).");
        process.exit(2);
      }
      hours = next;
    } else if (arg === "--origin") {
      const next = argv[++i];
      if (!next || !/^https?:\/\//.test(next)) {
        console.error("Invalid --origin URL (expected http:// or https://).");
        process.exit(2);
      }
      origin = next.replace(/\/+$/, "");
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }

  return { json, hours, origin };
}

interface CmdResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  notFound: boolean;
}

function runCmd(cmd: string, args: string[], timeoutMs = CLI_TIMEOUT_MS): Promise<CmdResult> {
  const t0 = performance.now();
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn(cmd, args, {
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

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function resolveCfBin(): string {
  const localCf = resolve(ROOT, "node_modules/.bin/cf");
  return existsSync(localCf) ? localCf : "cf";
}

async function fetchWithTimeout(
  url: string,
  method: "GET" | "HEAD" = "GET",
): Promise<{ ok: boolean; status: number; headers: Headers; text: string; ms: number; error?: string }> {
  const t0 = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "interleaf-health/1" },
    });
    const text = method === "HEAD" ? "" : await res.text();
    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      text,
      ms: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      headers: new Headers(),
      text: "",
      ms: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkRepo(): Promise<{ items: CheckItem[]; originMainSha: string | null }> {
  const [branchRes, headRes, originRes, statusRes, countsRes] = await Promise.all([
    runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"]),
    runCmd("git", ["rev-parse", "--short=7", "HEAD"]),
    runCmd("git", ["rev-parse", "--short=7", "origin/main"]),
    runCmd("git", ["status", "--porcelain", "--untracked-files=normal"]),
    runCmd("git", ["rev-list", "--left-right", "--count", "origin/main...HEAD"]),
  ]);

  if (!headRes.ok) {
    return {
      originMainSha: null,
      items: [{ section: "repo", name: "git", status: "warn", detail: "not inside a git repository" }],
    };
  }

  const branch = branchRes.stdout.trim() || "HEAD";
  const headSha = headRes.stdout.trim();
  const originMainSha = originRes.ok ? originRes.stdout.trim() : null;
  const dirtyCount = statusRes.stdout.trim() ? statusRes.stdout.trim().split("\n").length : 0;

  let behind = 0;
  let ahead = 0;
  if (countsRes.ok) {
    const parts = countsRes.stdout.trim().split(/\s+/).map(Number);
    behind = parts[0] ?? 0;
    ahead = parts[1] ?? 0;
  }

  const notes: string[] = [];
  if (dirtyCount > 0) notes.push(`${dirtyCount} dirty`);
  else notes.push("clean");
  if (behind > 0) notes.push(`behind origin/main by ${behind}`);
  if (ahead > 0) notes.push(`ahead of origin/main by ${ahead}`);
  if (behind === 0 && ahead === 0 && originMainSha) notes.push("synced with origin/main");

  const status: Status = dirtyCount > 0 || behind > 0 ? "warn" : "ok";
  return {
    originMainSha,
    items: [
      {
        section: "repo",
        name: "trunk",
        status,
        detail: `${branch} @ ${headSha} (${notes.join(", ")})`,
        data: { branch, headSha, originMainSha, dirtyCount, ahead, behind },
      },
    ],
  };
}

async function checkEdge(origin: string, originMainSha: string | null): Promise<CheckItem[]> {
  const [versionRes, configRes, accountConfigRes, ghConfigRes, corpusRes, searchRes, openApiRes, skillsRes, iosRes] =
    await Promise.all([
      fetchWithTimeout(`${origin}/version.json`),
      fetchWithTimeout(`${origin}/config.json`),
      fetchWithTimeout(`${ACCOUNT_ORIGIN}/config.json`),
      fetchWithTimeout(`${origin}/api/github/config`),
      fetchWithTimeout(`${origin}/pack/corpus-web.ilpack`, "HEAD"),
      fetchWithTimeout(`${origin}/pack/search-pack.json`, "HEAD"),
      fetchWithTimeout(`${origin}/openapi.json`, "HEAD"),
      fetchWithTimeout(`${origin}/.well-known/agent-skills/index.json`, "HEAD"),
      fetchWithTimeout(`${origin}/ios/version.json`),
    ]);

  const items: CheckItem[] = [];

  // /version.json
  if (!versionRes.ok) {
    items.push({
      section: "edge",
      name: "/version.json",
      status: "fail",
      ms: versionRes.ms,
      detail: versionRes.error ?? `HTTP ${versionRes.status}`,
    });
  } else {
    try {
      const v = JSON.parse(versionRes.text) as { full?: string; sha?: string };
      const sha = v.sha ?? "unknown";
      const mismatch = originMainSha && sha !== originMainSha;
      items.push({
        section: "edge",
        name: "/version.json",
        status: mismatch ? "warn" : "ok",
        ms: versionRes.ms,
        detail: mismatch
          ? `${v.full ?? sha} (differs from local origin/main ${originMainSha})`
          : `${v.full ?? sha}${originMainSha ? " (matches origin/main)" : ""}`,
        data: { full: v.full ?? null, sha },
      });
    } catch {
      items.push({
        section: "edge",
        name: "/version.json",
        status: "fail",
        ms: versionRes.ms,
        detail: "invalid JSON",
      });
    }
  }

  // /config.json helper
  const inspectConfig = (
    name: string,
    res: Awaited<ReturnType<typeof fetchWithTimeout>>,
    includeProviders: boolean,
  ): CheckItem => {
    if (!res.ok) {
      return { section: "edge", name, status: "fail", ms: res.ms, detail: res.error ?? `HTTP ${res.status}` };
    }
    try {
      const cfg = JSON.parse(res.text) as {
        interleafBackend?: boolean;
        accountsConfigured?: boolean;
        emailConfigured?: boolean;
        appleClientId?: string | null;
        googleConfigured?: boolean;
      };
      const coreOk = cfg.interleafBackend === true && cfg.accountsConfigured === true;
      const emailOk = cfg.emailConfigured === true;
      const status: Status = !coreOk ? "fail" : !emailOk ? "warn" : "ok";
      const flags = [
        `accounts=${cfg.accountsConfigured ? "on" : "off"}`,
        `email=${cfg.emailConfigured ? "on" : "off"}`,
        ...(includeProviders
          ? [
              `apple=${cfg.appleClientId ? "on" : "off"}`,
              `google=${cfg.googleConfigured ? "on" : "off"}`,
            ]
          : []),
      ];
      return {
        section: "edge",
        name,
        status,
        ms: res.ms,
        detail: flags.join(" "),
        data: cfg as Record<string, unknown>,
      };
    } catch {
      return { section: "edge", name, status: "fail", ms: res.ms, detail: "invalid JSON" };
    }
  };

  items.push(inspectConfig("/config.json", configRes, true));
  items.push(inspectConfig("account.route.bible", accountConfigRes, false));

  // /api/github/config
  if (!ghConfigRes.ok) {
    items.push({
      section: "edge",
      name: "/api/github/config",
      status: "fail",
      ms: ghConfigRes.ms,
      detail: ghConfigRes.error ?? `HTTP ${ghConfigRes.status}`,
    });
  } else {
    try {
      const ghCfg = JSON.parse(ghConfigRes.text) as { oauthEnabled?: boolean; appSlug?: string | null };
      items.push({
        section: "edge",
        name: "/api/github/config",
        status: ghCfg.oauthEnabled ? "ok" : "warn",
        ms: ghConfigRes.ms,
        detail: ghCfg.oauthEnabled
          ? `oauth=on${ghCfg.appSlug ? ` (${ghCfg.appSlug})` : ""}`
          : "oauth=off",
        data: ghCfg as Record<string, unknown>,
      });
    } catch {
      items.push({
        section: "edge",
        name: "/api/github/config",
        status: "fail",
        ms: ghConfigRes.ms,
        detail: "invalid JSON",
      });
    }
  }

  // Binary packs
  const inspectPack = (name: string, res: Awaited<ReturnType<typeof fetchWithTimeout>>): CheckItem => {
    if (!res.ok) {
      return { section: "edge", name, status: "fail", ms: res.ms, detail: res.error ?? `HTTP ${res.status}` };
    }
    const enc = res.headers.get("content-encoding") ?? "identity";
    const len = Number(res.headers.get("content-length") ?? "0");
    return {
      section: "edge",
      name,
      status: "ok",
      ms: res.ms,
      detail: len > 0 ? `HTTP ${res.status} (${enc}, ${formatBytes(len)})` : `HTTP ${res.status} (${enc})`,
      data: { status: res.status, encoding: enc, bytes: len || null },
    };
  };

  items.push(inspectPack("/pack/corpus-web", corpusRes));
  items.push(inspectPack("/pack/search-pack", searchRes));

  // Discovery endpoints
  for (const [name, res] of [
    ["/openapi.json", openApiRes],
    ["agent-skills index", skillsRes],
  ] as const) {
    items.push({
      section: "edge",
      name,
      status: res.ok ? "ok" : "fail",
      ms: res.ms,
      detail: res.ok ? `HTTP ${res.status}` : res.error ?? `HTTP ${res.status}`,
    });
  }

  // /ios/version.json (R2 OTA bucket)
  if (!iosRes.ok) {
    items.push({
      section: "edge",
      name: "/ios/version.json",
      status: "warn",
      ms: iosRes.ms,
      detail: iosRes.error ?? `HTTP ${iosRes.status}`,
    });
  } else {
    try {
      const ios = JSON.parse(iosRes.text) as {
        version?: string;
        build?: number | string;
        sha?: string;
        fullSha?: string;
        size?: string;
        updatedAt?: string;
      };
      const sha = ios.sha || (ios.fullSha ? ios.fullSha.slice(0, 7) : "?");
      const ver = ios.version ? `${ios.version} (${ios.build ?? "?"}) ` : "";
      items.push({
        section: "edge",
        name: "/ios/version.json",
        status: "ok",
        ms: iosRes.ms,
        detail: `${ver}@ ${sha}${ios.size ? ` ${ios.size}` : ""}${ios.updatedAt ? ` (${ios.updatedAt})` : ""}`,
        data: ios as Record<string, unknown>,
      });
    } catch {
      items.push({
        section: "edge",
        name: "/ios/version.json",
        status: "warn",
        ms: iosRes.ms,
        detail: "invalid JSON (check R2 OTA manifest generation)",
      });
    }
  }

  return items;
}

interface CfDeployment {
  id: string;
  source?: string;
  created_on?: string;
  versions?: Array<{ version_id: string; percentage: number }>;
}

interface CfWorkerBinding {
  name?: string;
  type?: string;
  database_id?: string;
  id?: string;
  namespace_id?: string;
  class_name?: string;
}

interface CfWorkerVersion {
  id?: string;
  exports?: Record<string, { type?: string; storage?: string }>;
  bindings?: CfWorkerBinding[];
}

interface CfTelemetryAggregate {
  groupKey?: string;
  groups?: Array<{ key: string; value: string | number }>;
  count?: number;
  value?: number;
}

interface CfTelemetryResponse {
  calculations?: Array<{ aggregates?: CfTelemetryAggregate[] }>;
}

async function checkCloudflare(hours: number): Promise<CheckItem[]> {
  const cfBin = resolveCfBin();
  const toMs = Date.now();
  const fromMs = toMs - hours * 3_600_000;

  const baseFilter = [{ key: "$metadata.service", operation: "eq", type: "string", value: WORKER_NAME }];

  const outcomesBody = JSON.stringify({
    queryId: `health-outcomes-${hours}h`,
    timeframe: { from: fromMs, to: toMs },
    view: "calculations",
    chart: false,
    parameters: {
      datasets: ["cloudflare-workers"],
      filters: baseFilter,
      calculations: [{ operator: "count", alias: "total" }],
      groupBys: [{ type: "string", value: "$workers.outcome" }],
      limit: 15,
    },
  });

  const statusesBody = JSON.stringify({
    queryId: `health-statuses-${hours}h`,
    timeframe: { from: fromMs, to: toMs },
    view: "calculations",
    chart: false,
    parameters: {
      datasets: ["cloudflare-workers"],
      filters: baseFilter,
      calculations: [{ operator: "count", alias: "total" }],
      groupBys: [{ type: "number", value: "$workers.event.response.status" }],
      limit: 25,
    },
  });

  const fiveXxBody = JSON.stringify({
    queryId: `health-5xx-${hours}h`,
    timeframe: { from: fromMs, to: toMs },
    view: "calculations",
    chart: false,
    parameters: {
      datasets: ["cloudflare-workers"],
      filters: [
        ...baseFilter,
        { key: "$workers.event.response.status", operation: "gte", type: "number", value: 500 },
      ],
      calculations: [{ operator: "count", alias: "total" }],
      limit: 5,
    },
  });

  const [deployRes, versionRes, outcomesRes, statusesRes, fiveXxRes] = await Promise.all([
    runCmd(cfBin, ["-q", "workers", "deployments", "list", "--worker", WORKER_NAME, "--per-page", "1"]),
    runCmd(cfBin, ["-q", "workers", "versions", "list", "--worker", WORKER_NAME, "--per-page", "1"]),
    runCmd(cfBin, ["-q", "o11y", "telemetry", "query", "--body", outcomesBody]),
    runCmd(cfBin, ["-q", "o11y", "telemetry", "query", "--body", statusesBody]),
    runCmd(cfBin, ["-q", "o11y", "telemetry", "query", "--body", fiveXxBody]),
  ]);

  if (deployRes.notFound) {
    return [
      { section: "cloudflare", name: "cf", status: "skip", detail: "cf CLI not found (run bun install)" },
    ];
  }

  const combinedErr = `${deployRes.stderr} ${deployRes.stdout}`;
  if (!deployRes.ok && /auth|login|token|unauthorized|401|403/i.test(combinedErr)) {
    return [
      { section: "cloudflare", name: "cf", status: "skip", detail: "cf CLI not authenticated (run cf auth login)" },
    ];
  }

  const items: CheckItem[] = [];

  // Deployment
  const deployJson = deployRes.ok ? extractJson<{ deployments?: CfDeployment[] }>(deployRes.stdout) : null;
  const latest = deployJson?.deployments?.[0];
  if (latest) {
    const verId = latest.versions?.[0]?.version_id?.slice(0, 8) ?? latest.id.slice(0, 8);
    items.push({
      section: "cloudflare",
      name: "deploy",
      status: "ok",
      ms: deployRes.ms,
      detail: `${verId} (${latest.created_on ?? "?"}${latest.source ? ` via ${latest.source}` : ""})`,
      data: { id: latest.id, versionId: latest.versions?.[0]?.version_id ?? null, createdOn: latest.created_on ?? null },
    });
  } else {
    items.push({
      section: "cloudflare",
      name: "deploy",
      status: "warn",
      ms: deployRes.ms,
      detail: "could not read latest deployment",
    });
  }

  // Live data-safety bindings (UserLeafDO SQLite, USER_LEAFS namespace, DB UUID continuity, backup key, D1 Time Travel)
  const versions = versionRes.ok ? extractJson<CfWorkerVersion[]>(versionRes.stdout) : null;
  const liveVer = versions?.[0];
  if (liveVer) {
    const bindings = liveVer.bindings ?? [];
    const doExport = liveVer.exports?.UserLeafDO;
    const doBinding = bindings.find((b) => b.name === "USER_LEAFS" && b.type === "durable_object_namespace");
    const dbBinding = bindings.find((b) => b.name === "DB" && b.type === "d1");
    const hasBackupKey = bindings.some((b) => b.name === "BACKUP_ENCRYPTION_KEY" && b.type === "secret_text");
    const liveDbId = dbBinding?.database_id ?? dbBinding?.id ?? null;
    const expectedDbId = process.env.INTERLEAF_AUTH_D1_ID?.trim() || null;

    const failures: string[] = [];
    const warnings: string[] = [];
    if (!doExport || doExport.type !== "durable-object" || doExport.storage !== "sqlite") {
      failures.push("UserLeafDO sqlite export missing");
    }
    if (!doBinding || doBinding.class_name !== "UserLeafDO" || !doBinding.namespace_id) {
      failures.push("USER_LEAFS binding missing/mismatched");
    }
    if (!liveDbId) {
      failures.push("DB D1 binding missing");
    } else if (expectedDbId && liveDbId !== expectedDbId) {
      failures.push(`DB UUID drift (live=${liveDbId.slice(0, 8)} != env=${expectedDbId.slice(0, 8)})`);
    }
    if (!hasBackupKey) {
      warnings.push("BACKUP_ENCRYPTION_KEY unset");
    }

    const bindStatus: Status = failures.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "ok";
    const bindSummary = [
      `DO=${doBinding?.namespace_id ? `sqlite:${doBinding.namespace_id.slice(0, 8)}` : "missing"}`,
      `DB=${liveDbId ? liveDbId.slice(0, 8) : "missing"}${expectedDbId && liveDbId === expectedDbId ? " (matches env)" : ""}`,
      `backupKey=${hasBackupKey ? "set" : "missing"}`,
      ...failures,
      ...warnings,
    ].join("  ");
    items.push({
      section: "cloudflare",
      name: "data-safety",
      status: bindStatus,
      ms: versionRes.ms,
      detail: bindSummary,
      data: {
        doStorage: doExport?.storage ?? null,
        doNamespaceId: doBinding?.namespace_id ?? null,
        dbId: liveDbId,
        matchesEnvDbId: expectedDbId ? liveDbId === expectedDbId : null,
        hasBackupKey,
        failures,
        warnings,
      },
    });

    if (liveDbId && /^[a-f0-9-]{8,64}$/i.test(liveDbId)) {
      const ttRes = await runCmd(cfBin, ["-q", "d1", "time-travel", "get-bookmark", liveDbId]);
      const ttJson = ttRes.ok ? extractJson<{ bookmark?: string }>(ttRes.stdout) : null;
      const bookmark = ttJson?.bookmark?.trim() || null;
      items.push({
        section: "cloudflare",
        name: "d1 time-travel",
        status: bookmark ? "ok" : "warn",
        ms: ttRes.ms,
        detail: bookmark ? `ok (bookmark ${bookmark.slice(0, 26)}...)` : "could not read D1 Time Travel bookmark",
        data: { dbId: liveDbId, bookmark },
      });
    }
  } else {
    items.push({
      section: "cloudflare",
      name: "data-safety",
      status: "warn",
      ms: versionRes.ms,
      detail: "could not inspect live Worker bindings",
    });
  }

  // Outcomes
  const outcomesJson = outcomesRes.ok ? extractJson<CfTelemetryResponse>(outcomesRes.stdout) : null;
  const outcomeAggs = outcomesJson?.calculations?.[0]?.aggregates;
  if (outcomeAggs) {
    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of outcomeAggs) {
      const key = String(row.groupKey ?? row.groups?.[0]?.value ?? "unknown");
      const val = Number(row.count ?? row.value ?? 0);
      counts[key] = (counts[key] ?? 0) + val;
      total += val;
    }
    const hardErrors =
      (counts.exception ?? 0) +
      (counts.exceededCpu ?? 0) +
      (counts.exceededMemory ?? 0) +
      (counts.scriptNotFound ?? 0);
    const summaryParts = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${fmtNum(v)}`);
    if (hardErrors === 0) summaryParts.push("errors=0");

    items.push({
      section: "cloudflare",
      name: `outcomes (${hours}h)`,
      status: hardErrors > 0 ? "fail" : "ok",
      ms: outcomesRes.ms,
      detail: `${fmtNum(total)} reqs (${summaryParts.join(", ")})`,
      data: { total, hardErrors, counts },
    });
  } else {
    items.push({
      section: "cloudflare",
      name: `outcomes (${hours}h)`,
      status: "warn",
      ms: outcomesRes.ms,
      detail: "telemetry query unavailable",
    });
  }

  // HTTP statuses + explicit 5xx count
  const statusesJson = statusesRes.ok ? extractJson<CfTelemetryResponse>(statusesRes.stdout) : null;
  const fiveXxJson = fiveXxRes.ok ? extractJson<CfTelemetryResponse>(fiveXxRes.stdout) : null;
  const statusAggs = statusesJson?.calculations?.[0]?.aggregates;
  if (statusAggs) {
    let s2xx = 0;
    let s3xx = 0;
    let s4xx = 0;
    let s5xx = 0;
    let sOther = 0;
    for (const row of statusAggs) {
      const code = Number(row.groups?.[0]?.value ?? row.groupKey ?? 0);
      const val = Number(row.count ?? row.value ?? 0);
      if (code >= 200 && code < 300) s2xx += val;
      else if (code >= 300 && code < 400) s3xx += val;
      else if (code >= 400 && code < 500) s4xx += val;
      else if (code >= 500) s5xx += val;
      else sOther += val;
    }
    const exact5xx = Number(fiveXxJson?.calculations?.[0]?.aggregates?.[0]?.count ?? s5xx);
    s5xx = Math.max(s5xx, exact5xx);

    const status: Status = s5xx >= 10 ? "fail" : s5xx > 0 ? "warn" : "ok";
    items.push({
      section: "cloudflare",
      name: `statuses (${hours}h)`,
      status,
      ms: statusesRes.ms,
      detail: `2xx=${fmtNum(s2xx)}  3xx=${fmtNum(s3xx)}  4xx=${fmtNum(s4xx)}  5xx=${fmtNum(s5xx)}${sOther > 0 ? `  ws/other=${fmtNum(sOther)}` : ""}`,
      data: { "2xx": s2xx, "3xx": s3xx, "4xx": s4xx, "5xx": s5xx, other: sOther },
    });
  } else {
    items.push({
      section: "cloudflare",
      name: `statuses (${hours}h)`,
      status: "warn",
      ms: statusesRes.ms,
      detail: "status aggregation unavailable",
    });
  }

  return items;
}

interface GhRun {
  status: string;
  conclusion: string | null;
  headSha: string;
  createdAt: string;
  displayTitle: string;
  url: string;
}

interface GhRelease {
  tagName: string;
  publishedAt: string;
  isDraft: boolean;
}

async function checkGitHub(): Promise<CheckItem[]> {
  const [runsRes, releaseRes] = await Promise.all([
    runCmd("gh", [
      "run",
      "list",
      "--workflow",
      "ci.yml",
      "--branch",
      "main",
      "--limit",
      "3",
      "--json",
      "status,conclusion,headSha,createdAt,displayTitle,url",
    ]),
    runCmd("gh", ["release", "list", "--limit", "1", "--json", "tagName,publishedAt,isDraft"]),
  ]);

  if (runsRes.notFound) {
    return [{ section: "github", name: "gh", status: "skip", detail: "gh CLI not installed" }];
  }
  if (!runsRes.ok && /auth|login|token/i.test(runsRes.stderr)) {
    return [{ section: "github", name: "gh", status: "skip", detail: "gh CLI not authenticated" }];
  }

  const items: CheckItem[] = [];

  const runs = runsRes.ok ? extractJson<GhRun[]>(runsRes.stdout) : null;
  const latest = runs?.[0];
  if (latest) {
    const sha = latest.headSha.slice(0, 7);
    const outcome = latest.conclusion || latest.status;
    let status: Status = "ok";
    if (outcome === "failure" || outcome === "timed_out") status = "fail";
    else if (outcome !== "success") status = "warn";
    items.push({
      section: "github",
      name: "CI (main)",
      status,
      ms: runsRes.ms,
      detail: `${outcome}  ${sha}  "${latest.displayTitle}"`,
      data: { status: latest.status, conclusion: latest.conclusion, sha, createdAt: latest.createdAt, url: latest.url },
    });
  } else {
    items.push({
      section: "github",
      name: "CI (main)",
      status: "warn",
      ms: runsRes.ms,
      detail: "could not read CI runs",
    });
  }

  const releases = releaseRes.ok ? extractJson<GhRelease[]>(releaseRes.stdout) : null;
  const rel = releases?.[0];
  if (rel) {
    const date = rel.publishedAt ? rel.publishedAt.slice(0, 10) : "?";
    items.push({
      section: "github",
      name: "release",
      status: "ok",
      ms: releaseRes.ms,
      detail: `${rel.tagName} (${date}${rel.isDraft ? ", draft" : ""})`,
      data: { tagName: rel.tagName, publishedAt: rel.publishedAt, isDraft: rel.isDraft },
    });
  } else if (releaseRes.ok) {
    items.push({
      section: "github",
      name: "release",
      status: "ok",
      ms: releaseRes.ms,
      detail: "no published releases yet",
    });
  }

  return items;
}

function overallStatus(items: CheckItem[]): Status {
  if (items.some((i) => i.status === "fail")) return "fail";
  if (items.some((i) => i.status === "warn")) return "warn";
  return "ok";
}

function tag(s: Status): string {
  switch (s) {
    case "ok":
      return "[ok]  ";
    case "warn":
      return "[warn]";
    case "fail":
      return "[fail]";
    case "skip":
      return "[skip]";
  }
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const { json, hours, origin } = parseArgs(process.argv.slice(2));

  const repoResult = await checkRepo();
  const [edgeItems, cfItems, ghItems] = await Promise.all([
    checkEdge(origin, repoResult.originMainSha),
    checkCloudflare(hours),
    checkGitHub(),
  ]);

  const items: CheckItem[] = [...repoResult.items, ...edgeItems, ...cfItems, ...ghItems];
  const overall = overallStatus(items);
  const elapsedMs = Math.round(performance.now() - t0);
  const generatedAt = new Date().toISOString();

  const counts = {
    ok: items.filter((i) => i.status === "ok").length,
    warn: items.filter((i) => i.status === "warn").length,
    fail: items.filter((i) => i.status === "fail").length,
    skip: items.filter((i) => i.status === "skip").length,
  };

  if (json) {
    console.log(
      JSON.stringify(
        {
          status: overall,
          generatedAt,
          origin,
          windowHours: hours,
          elapsedMs,
          counts,
          checks: items,
        },
        null,
        2,
      ),
    );
  } else {
    const sections: Array<{ key: CheckItem["section"]; title: string }> = [
      { key: "repo", title: "Repo" },
      { key: "edge", title: `Edge (${origin})` },
      { key: "cloudflare", title: `Cloudflare (${WORKER_NAME}, last ${hours}h)` },
      { key: "github", title: "GitHub (dpshde/interleaf)" },
    ];

    console.log(`# Interleaf Health — ${generatedAt} [${overall.toUpperCase()}]`);
    for (const sec of sections) {
      const secItems = items.filter((i) => i.section === sec.key);
      if (secItems.length === 0) continue;
      console.log(`\n## ${sec.title}`);
      const pad = Math.max(...secItems.map((i) => i.name.length), 12);
      for (const item of secItems) {
        const msStr = typeof item.ms === "number" && sec.key === "edge" ? `${String(item.ms).padStart(4)}ms  ` : "";
        console.log(`  ${tag(item.status)} ${item.name.padEnd(pad)}  ${msStr}${item.detail}`);
      }
    }
    console.log(
      `\nSummary: ${counts.ok} ok, ${counts.warn} warn, ${counts.fail} fail, ${counts.skip} skip (${(elapsedMs / 1000).toFixed(1)}s)`,
    );
  }

  if (overall === "fail") {
    process.exit(1);
  }
}

await main();
