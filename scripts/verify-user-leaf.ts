#!/usr/bin/env bun
/**
 * End-to-end Bun SQLite verification suite for Interleaf's donated auth layer
 * (`worker/auth/*`), per-user `.leaf` Durable Object (`worker/user-leaf.ts`),
 * live WebSocket broadcast payloads, 1-click `.jsonl` import, Proofs/Schedule
 * thin sidecar, and `/v2/*` transition compatibility.
 */
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { handleAuthAndOAuth, type AuthEnv, type D1DatabaseLike, type D1PreparedStatementLike } from "../worker/auth/auth";
import { sha256B64u } from "../worker/auth/clients";
import type { DurableObjectNamespaceLike, DurableObjectStubLike, SqlStorageLike } from "../worker/auth/types";
import { decryptBackupSecret, encryptBackupSecret, executeColdBackupSync } from "../worker/cold-backup";
import { buildColdBackupCommitMessage, diffLeafForCommit } from "../worker/cold-backup-diff";
import { UserLeafEngine } from "../worker/user-leaf";
import { setWorkerWasmInstanceForTest } from "../worker/wasm";
import workerDefault from "../worker/index";

const ROOT = resolve(import.meta.dir, "..");
setWorkerWasmInstanceForTest(
  new WebAssembly.Module(readFileSync(resolve(ROOT, "src/core/interleaf_wasm.wasm"))),
);
let passed = 0;

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  passed++;
}

function createBunD1(): D1DatabaseLike {
  const db = new Database(":memory:");
  for (const file of [
    "0001_auth.sql",
    "0002_rate_limits.sql",
    "0003_passkey_name.sql",
    "0004_auth_indexes.sql",
    "0005_google_auth.sql",
    "0006_reading_circles.sql",
  ]) {
    db.exec(readFileSync(resolve(ROOT, "migrations", file), "utf8"));
  }

  function makeStmt(query: string, params: unknown[] = []): D1PreparedStatementLike {
    return {
      bind(...values: unknown[]) {
        return makeStmt(query, values);
      },
      async first<T = Record<string, unknown>>() {
        const stmt = db.query(query);
        const row = stmt.get(...(params as never[])) as T | null;
        return row ?? null;
      },
      async run() {
        db.query(query).run(...(params as never[]));
        return { success: true };
      },
      async all<T = Record<string, unknown>>() {
        const rows = db.query(query).all(...(params as never[])) as T[];
        return { results: rows };
      },
    };
  }

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]) {
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.run()) as unknown as T);
      }
      return out;
    },
  };
}

function createBunSqlAdapter(): SqlStorageLike {
  const db = new Database(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.query(query);
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.includes("RETURNING")) {
        const rows = stmt.all(...(bindings as never[])) as Record<string, unknown>[];
        return { toArray: () => rows };
      }
      stmt.run(...(bindings as never[]));
      return { toArray: () => [] };
    },
  };
}

interface BroadcastEvent {
  userId: string;
  rev: number;
  actor: string;
  leafSource: string;
  readsCount: number;
  highlightsCount: number;
}

function createUserLeafNamespace(opts: {
  coldBackupEnv?: { BACKUP_ENCRYPTION_KEY?: string };
  fetchImpl?: typeof fetch;
} = {}) {
  const engines = new Map<string, UserLeafEngine>();
  const broadcasts: BroadcastEvent[] = [];
  const closedTags: string[] = [];
  const scheduledAlarms = new Map<string, number | null>();

  const ns: DurableObjectNamespaceLike = {
    idFromName(name: string) {
      return name;
    },
    get(id: unknown): DurableObjectStubLike {
      const userId = String(id);
      let engine = engines.get(userId);
      if (!engine) {
        engine = new UserLeafEngine({
          sql: createBunSqlAdapter(),
          coldBackupEnv: opts.coldBackupEnv,
          fetchImpl: opts.fetchImpl,
          setAlarm: (atMs) => {
            scheduledAlarms.set(userId, atMs);
          },
          deleteAlarm: () => {
            scheduledAlarms.set(userId, null);
          },
          broadcast: ({ rev, actor, snapshot }) => {
            broadcasts.push({
              userId,
              rev,
              actor,
              leafSource: snapshot.leafSource,
              readsCount: snapshot.reads.length,
              highlightsCount: snapshot.highlights.length,
            });
          },
          closeWebSockets: (tag) => {
            closedTags.push(tag ?? "*");
          },
        });
        engines.set(userId, engine);
      }
      return {
        fetch(req: Request | string, init?: RequestInit) {
          const request = typeof req === "string" ? new Request(req, init) : req;
          return engine!.fetch(request);
        },
      };
    },
  };
  return { ns, engines, broadcasts, closedTags, scheduledAlarms };
}

async function run() {
  const db = createBunD1();
  const { ns, engines, broadcasts, closedTags, scheduledAlarms } = createUserLeafNamespace({
    coldBackupEnv: { BACKUP_ENCRYPTION_KEY: "test-cold-backup-secret-key-256bit" },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("api.github.com/repos/dpshde/study-backup/contents/study.leaf")) {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          if (mockGitHubRepo.content === null) {
            return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
          }
          return Response.json({
            sha: mockGitHubRepo.sha,
            encoding: "base64",
            content: Buffer.from(mockGitHubRepo.content, "utf8").toString("base64"),
          });
        }
        if (method === "PUT") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { content?: string; message?: string };
          mockGitHubRepo.content = Buffer.from(body.content ?? "", "base64").toString("utf8");
          mockGitHubRepo.commitCount += 1;
          mockGitHubRepo.sha = `sha_${mockGitHubRepo.commitCount}`;
          mockGitHubRepo.lastMessage = body.message ?? "";
          return Response.json({
            commit: { sha: `commit_${mockGitHubRepo.commitCount}` },
            content: { sha: mockGitHubRepo.sha },
          });
        }
      }
      return new Response("unexpected fetch", { status: 500 });
    }) as typeof fetch,
  });
  const mockGitHubRepo: { content: string | null; sha: string; commitCount: number; lastMessage: string } = {
    content: null,
    sha: "",
    commitCount: 0,
    lastMessage: "",
  };
  let lastCode = "";
  const now = 1797400000000; // 2026-12-16

  const authEnv: AuthEnv = {
    DB: db,
    USER_LEAFS: ns,
    now: () => now,
    sendEmail: async (msg) => {
      lastCode = msg.code;
    },
  };

  // 1. Fail-closed when DB/USER_LEAFS are unbound (self-hosted zero-account mode)
  const unconfiguredRes = await workerDefault.fetch(
    new Request("https://interleaf.example/auth/me"),
    { ASSETS: { fetch: async () => new Response("ok") } },
  );
  assert(unconfiguredRes.status === 503, "unconfigured /auth/me must fail closed with 503");

  // 2. Host redirect on account.route.bible -> https://route.bible/account
  const redirRes = await workerDefault.fetch(
    new Request("https://account.route.bible/?next=%2Fschedule"),
    { ASSETS: { fetch: async () => new Response("ok") }, DB: db, USER_LEAFS: ns },
  );
  assert(redirRes.status === 301, "account.route.bible/ must 301 redirect");
  assert(
    redirRes.headers.get("location") === "https://route.bible/account?next=%2Fschedule",
    "account.route.bible/ must redirect to route.bible/account preserving query",
  );

  // 3. Email OTP sign-in on account.route.bible sets first-party .route.bible cookies + provisions fresh .leaf DO
  const sendRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/auth/email/send", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://route.bible" },
      body: JSON.stringify({ email: "dylan@example.com" }),
    }),
    authEnv,
  );
  assert(sendRes?.status === 200, "email send must succeed");
  assert(/^\d{6}$/.test(lastCode), "email OTP must be 6 digits");

  const verifyRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/auth/email/verify", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://route.bible" },
      body: JSON.stringify({ email: "dylan@example.com", code: lastCode, name: "Dylan" }),
    }),
    authEnv,
  );
  assert(verifyRes?.status === 200, "email verify must succeed");
  const setCookies = verifyRes!.headers.getSetCookie();
  assert(
    setCookies.some((c) => c.includes("selah_session=sv2.") && c.includes("Domain=.route.bible") && c.includes("HttpOnly")),
    "must set HttpOnly Domain=.route.bible selah_session cookie",
  );
  assert(
    setCookies.some((c) => c.includes("rb_signed_in=1") && c.includes("Domain=.route.bible")),
    "must set rb_signed_in=1 hint cookie",
  );
  assert(
    verifyRes!.headers.get("access-control-allow-origin") === "https://route.bible" &&
      verifyRes!.headers.get("access-control-allow-credentials") === "true",
    "must return exact-origin credentialed CORS for https://route.bible",
  );

  const verifyJson = (await verifyRes!.json()) as { token: string; user: { id: string; name: string } };
  const ownerToken = verifyJson.token;
  const userId = verifyJson.user.id;
  assert(ownerToken.startsWith(`sv2.${userId}.`), "token must self-route with userId");

  const workerEnv = {
    ASSETS: { fetch: async () => new Response("ok") },
    DB: db,
    USER_LEAFS: ns,
  };

  // 4. Fresh account has a valid canonical `.leaf` file immediately
  const leafRes0 = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/leaf", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(leafRes0.status === 200, "GET /api/me/leaf must succeed");
  const initialLeaf = await leafRes0.text();
  assert(initialLeaf.includes('title "Dylan"'), "initial .leaf must include title");
  assert(initialLeaf.includes("by human:dylan"), "initial .leaf must include human:<slug> actor");

  // 5. Structured mutations: highlight mark + multi-line outline note + chapter-by-chapter reads + xref -> live WS broadcast
  const mutRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "op-1",
        ops: [
          { op: "mark.set", refs: ["ROM.8.1", "ROM.8.2"], style: "blue", date: "2026-12-16" },
          {
            op: "note.set",
            ref: "ROM.8.1",
            lines: [
              { text: "Forensic acquittal in Christ.", depth: 0, bullet: true },
              { text: "Answers [[ROM.5.16]].", depth: 1, bullet: true },
            ],
          },
          { op: "read.set", refs: ["GEN.1", "GEN.2"], date: "2026-12-16", plan: "The Bible in a Year", done: true },
          { op: "xref.add", from: "ROM.8.1", to: "ISA.53.5", rel: "fulfills" },
        ],
        sidecarEvents: [
          {
            id: "ev_proofsreview12345678",
            ts: now,
            app: "route.bible",
            kind: "srs.reviewed",
            ref: "ROM.8.1",
            tags: ["book:ROM", "card:ROM.8.1#text"],
            data: { cardKey: "ROM.8.1#text", rating: 3, rung: "S1" },
          },
        ],
      }),
    }),
    workerEnv,
  );
  assert(mutRes.status === 200, "POST /api/me/mutate must succeed");
  const mutJson = (await mutRes.json()) as {
    ok: boolean;
    rev: number;
    snapshot: {
      leafSource: string;
      highlights: Array<{ ref: string; color: string }>;
      blocks: Array<{ outlineId: string; text: string; parentId: string | null }>;
      reads: Array<{ ref: string; date: string; plan: string | null }>;
      xrefs: Array<{ from: string; to: string; rel: string }>;
      srs: { cards: Array<{ cardKey: string; reviewCount: number }> };
    };
  };
  assert(mutJson.ok && mutJson.rev >= 1, "mutate must advance rev");
  assert(mutJson.snapshot.highlights.length === 2, "must project 2 verse highlights");
  assert(mutJson.snapshot.blocks.length === 2, "must project 2 hierarchical note blocks");
  assert(mutJson.snapshot.blocks[1]!.parentId === mutJson.snapshot.blocks[0]!.id, "nested note bullet must keep parentId");
  assert(mutJson.snapshot.reads.length === 2, "must project 2 chapter reads (GEN.1, GEN.2)");
  assert(mutJson.snapshot.xrefs.length === 1 && mutJson.snapshot.xrefs[0]!.to === "ISA.53.5", "must preserve xref");
  assert(mutJson.snapshot.srs.cards.length === 1 && mutJson.snapshot.srs.cards[0]!.reviewCount === 1, "must project Proofs SRS sidecar");
  assert(broadcasts.length >= 1 && broadcasts[broadcasts.length - 1]!.readsCount === 2, "must broadcast live DO update");

  // 6. Toggle one chapter unread (GEN.2) while keeping GEN.1 read
  const uncheckRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        opId: "op-2",
        ops: [{ op: "read.set", refs: ["GEN.2"], date: "2026-12-16", plan: "The Bible in a Year", done: false }],
      }),
    }),
    workerEnv,
  );
  const uncheckJson = (await uncheckRes.json()) as { snapshot: { reads: Array<{ ref: string }> } };
  assert(uncheckJson.snapshot.reads.length === 1 && uncheckJson.snapshot.reads[0]!.ref === "GEN.1", "unchecking GEN.2 must keep GEN.1 read");

  // 7. Server-side Rust WASM query over the user's `.leaf` file
  const queryRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/query", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ query: 'reads where plan ~ "Year"' }),
    }),
    workerEnv,
  );
  const queryJson = (await queryRes.json()) as { ok: boolean; items: Array<{ ref: string }> };
  assert(queryJson.ok && queryJson.items.length === 1 && queryJson.items[0]!.ref === "GEN.1", "WASM query must find GEN.1 read");

  // 8. Strict blame guard on raw `.leaf` sync (`E003` rejected)
  const badAiRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/sync", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        opId: "bad-ai-1",
        source: "by ai:bot\nstatus verified\n@ROM.8.1\n  mark gold\n",
        baseSource: null,
      }),
    }),
    workerEnv,
  );
  assert(badAiRes.status === 400, "strict blame E003 must reject AI self-verification");

  // 9. 1-click Selah Vault `.jsonl` import merges highlights/notes into `.leaf` + Proofs/Schedule plans into thin sidecar
  const sampleJsonl = [
    JSON.stringify({ "selah-vault": 2, library: "u_old", name: "Old Library", exportedAt: now }),
    JSON.stringify({ id: "ev_hl_import_12345678", ts: now - 1000, app: "route.bible", kind: "highlight.set", ref: "JHN.3.16", tags: ["book:JHN"], data: { color: "green" } }),
    JSON.stringify({ id: "ev_plan_import_123456", ts: now - 500, app: "route.bible", kind: "schedule.plan.set", ref: null, tags: ["plan:church"], data: { id: "church", name: "Church Plan", readings: [{ day: 1, reading: "John 1-3" }] } }),
    JSON.stringify({ id: "ev_srs_import_1234567", ts: now - 200, app: "route.bible", kind: "srs.card", ref: "JHN.3.16", tags: [], data: { cardKey: "JHN.3.16#ref", action: "add" } }),
  ].join("\n");
  const impRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/import?filename=backup.jsonl", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/x-ndjson" },
      body: sampleJsonl,
    }),
    workerEnv,
  );
  assert(impRes.status === 200, "1-click .jsonl import must succeed");
  const impJson = (await impRes.json()) as {
    importedMarks: number;
    importedSidecar: number;
    snapshot: {
      leafSource: string;
      highlights: Array<{ ref: string; color: string }>;
      schedules: { plans: Array<{ id: string }> };
      srs: { cards: Array<{ cardKey: string }> };
    };
  };
  assert(impJson.importedMarks >= 1, "must import JHN.3.16 mark into .leaf");
  assert(impJson.snapshot.leafSource.includes("@JHN.3.16"), ".leaf must now contain @JHN.3.16");
  assert(impJson.snapshot.highlights.some((h) => h.ref === "JHN.3.16" && h.color === "green"), "must preserve green highlight color");
  assert(impJson.snapshot.schedules.plans.some((p) => p.id === "church"), "must preserve custom schedule plan in sidecar");
  assert(impJson.snapshot.srs.cards.some((c) => c.cardKey === "JHN.3.16#ref"), "must preserve Proofs SRS card in sidecar");

  // 10. OAuth 2.1 + PKCE full flow (iOS / preview / MCP) + refresh rotation + grant revocation closing WS
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const challenge = await sha256B64u(verifier);
  const authPost = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "route.bible",
        redirect_uri: "routebible://oauth/callback",
        scope: "read leaf:write highlights:write notes:write schedules:write srs:write",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "state12345678",
        approve: true,
      }),
    }),
    authEnv,
  );
  assert(authPost?.status === 200, "OAuth approve must succeed");
  const authOut = (await authPost!.json()) as { redirect_to: string };
  const code = new URL(authOut.redirect_to).searchParams.get("code")!;
  assert(Boolean(code), "OAuth redirect must carry code");

  const tokRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: "routebible://oauth/callback",
        client_id: "route.bible",
        code_verifier: verifier,
      }),
    }),
    authEnv,
  );
  assert(tokRes?.status === 200, "OAuth token exchange must succeed");
  const tokJson = (await tokRes!.json()) as { access_token: string; refresh_token: string };
  assert(tokJson.access_token.startsWith(`sv2.${userId}.`), "OAuth access token must be sv2");
  assert(tokJson.refresh_token.startsWith(`svr2.${userId}.`), "OAuth refresh token must be svr2");

  // Legacy /v2/bootstrap + /v2/events from iOS OAuth token writes directly into `.leaf`
  const v2Write = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/events", {
      method: "POST",
      headers: { authorization: `Bearer ${tokJson.access_token}`, "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            id: "ev_ios_hl_1234567890",
            ts: now + 1000,
            app: "route.bible",
            kind: "highlight.set",
            ref: "PSA.23.1",
            tags: ["book:PSA"],
            data: { color: "yellow" },
          },
        ],
      }),
    }),
    workerEnv,
  );
  assert(v2Write.status === 200, "legacy /v2/events write must succeed");
  const bootRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/bootstrap", {
      headers: { authorization: `Bearer ${tokJson.access_token}` },
    }),
    workerEnv,
  );
  const bootJson = (await bootRes.json()) as { seq: number; leafSource: string; highlights: Array<{ ref: string }> };
  assert(bootJson.leafSource.includes("@PSA.23.1"), "legacy /v2/events highlight must materialize into .leaf");
  assert(bootJson.highlights.some((h) => h.ref === "PSA.23.1"), "/v2/bootstrap must project PSA.23.1");

  // Direct `.leaf` sync after legacy cursor must signal legacy `/v2/events?after=` to re-bootstrap (`seq: 0`)
  const cursorBeforeDirectSync = bootJson.seq;
  const directSyncRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/sync", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokJson.access_token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "direct-sync-cursor-check",
        source: `${bootJson.leafSource}\n@EPH.2.8\n  mark green\n`,
        baseSource: bootJson.leafSource,
      }),
    }),
    workerEnv,
  );
  assert(directSyncRes.status === 200, "direct /api/me/sync must succeed");
  const legacyAfterDirect = await workerDefault.fetch(
    new Request(`https://account.route.bible/v2/events?after=${cursorBeforeDirectSync}&limit=100`, {
      headers: { authorization: `Bearer ${tokJson.access_token}` },
    }),
    workerEnv,
  );
  const legacyAfterDirectJson = (await legacyAfterDirect.json()) as { seq: number; events: unknown[] };
  assert(
    legacyAfterDirectJson.seq === 0,
    "GET /v2/events?after= must return seq:0 after direct .leaf sync so legacy iOS re-bootstraps",
  );

  // Revoke OAuth grant -> closes tagged WS
  const grantsRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  const grantsJson = (await grantsRes.json()) as { grants: Array<{ id: string }> };
  assert(grantsJson.grants.length === 1, "must list 1 connected OAuth grant");
  const delGrantRes = await workerDefault.fetch(
    new Request(`https://account.route.bible/api/me/grants/${grantsJson.grants[0]!.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(delGrantRes.status === 200 && closedTags.includes(grantsJson.grants[0]!.id), "revoking grant must close its WS tag");

  // 10b. Automatic GitHub Cold-Storage Backup via UserLeafDO.alarm() + AES-256-GCM + 3-way merge
  const encSample = await encryptBackupSecret("github_pat_super_secret_token", "test-cold-backup-secret-key-256bit");
  assert(!encSample.includes("github_pat_super_secret_token"), "encrypted backup secret must not expose plaintext");
  assert(
    (await decryptBackupSecret(encSample, "test-cold-backup-secret-key-256bit")) === "github_pat_super_secret_token",
    "AES-256-GCM backup token decrypt must round-trip cleanly",
  );

  const connectBackupRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/backup/github", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        owner: "dpshde",
        repo: "study-backup",
        branch: "main",
        path: "study.leaf",
        login: "dpshde",
        accessToken: "github_pat_test_12345",
      }),
    }),
    workerEnv,
  );
  assert(connectBackupRes.status === 200, "PUT /api/me/backup/github must succeed");
  const connectBackupJson = (await connectBackupRes.json()) as {
    ok: boolean;
    status: { connected: boolean; owner: string; repo: string; dirty: boolean; lastCommitSha: string | null };
  };
  assert(connectBackupJson.ok && connectBackupJson.status.connected, "cold backup must report connected");
  assert(mockGitHubRepo.commitCount === 1 && mockGitHubRepo.content?.includes("@EPH.2.8"), "initial connect must back up study.leaf to GitHub");
  assert(
    mockGitHubRepo.lastMessage.startsWith("Initial study.leaf backup"),
    `initial cold backup commit message must describe initial backup (got: ${mockGitHubRepo.lastMessage})`,
  );
  assert(!JSON.stringify(connectBackupJson).includes("github_pat_test_12345"), "backup status must never leak plaintext token");

  // Trigger a `.leaf` write from route.bible -> must mark dirty & schedule debounced DO alarm!
  const mutForAlarmRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "alarm-trigger-op-1",
        ops: [{ op: "read.set", refs: ["ROM.8"], date: "2026-12-16", plan: "Bible in a Year", done: true }],
      }),
    }),
    workerEnv,
  );
  assert(mutForAlarmRes.status === 200, "mutate must succeed and schedule cold backup alarm");
  assert((scheduledAlarms.get(userId) ?? 0) > Date.now(), "UserLeafDO must schedule a future DO alarm after .leaf write");

  // Simulate an external Git edit (e.g. CLI / Obsidian) landing on GitHub before the DO alarm fires!
  mockGitHubRepo.content = `${mockGitHubRepo.content}\n@PSA.119.105\n  mark purple\n`;
  mockGitHubRepo.sha = "sha_external_cli_edit";

  // Fire UserLeafDO.alarm() -> must 3-way merge BOTH external GitHub edit AND local ROM.8 read, commit, and broadcast!
  const userEngine = engines.get(userId)!;
  const alarmOutcome = await userEngine.handleAlarm();
  assert(alarmOutcome?.ok === true, "UserLeafDO.alarm() must succeed");
  assert(mockGitHubRepo.commitCount === 2, "DO alarm must commit merged study.leaf to GitHub");
  assert(
    Boolean(mockGitHubRepo.content?.includes("@ROM.8") && mockGitHubRepo.content?.includes("@PSA.119.105")),
    "DO alarm 3-way merge must preserve both local route.bible read and external GitHub mark",
  );
  assert(
    mockGitHubRepo.lastMessage.startsWith("Read Rom 8 (Bible in a Year)") &&
      mockGitHubRepo.lastMessage.includes('+ read @ROM.8 (2026-12-16, plan "Bible in a Year")') &&
      !mockGitHubRepo.lastMessage.includes("@PSA.119.105"),
    `DO alarm commit message must describe only the real semantic delta (got: ${mockGitHubRepo.lastMessage})`,
  );

  // 10c. Regression tests for formatting-only tag-order churn (ff9b8784) & semantic commit messages
  const legacyUnsortedRemote = [
    'title "DPS Prim Library"',
    "v11n eng",
    "by human:dylan",
    "",
    "@ACT.20.7",
    "  mark underline #saved #route-bible [date 2026-10-24]",
    "",
    "@ROM.5.3-5",
    "  mark gold #route-bible [date 2026-11-03]",
    "  mark underline #saved #route-bible [date 2026-10-24]",
    "",
    "@HEB.12",
    "  mark underline #saved #route-bible [date 2026-10-24]",
    "",
  ].join("\n");
  const canonicalSortedLocal = legacyUnsortedRemote.replaceAll("#saved #route-bible", "#route-bible #saved");

  const tagOnlyDiff = diffLeafForCommit(legacyUnsortedRemote, canonicalSortedLocal);
  assert(tagOnlyDiff.totalChanges === 0, "tag-order-only differences must produce 0 semantic changes");

  let tagOnlyPutCalls = 0;
  const tagOnlyRec = {
    owner: "dpshde",
    repo: "dps-study-bible",
    branch: "main",
    path: "study.leaf",
    login: "dpshde",
    encryptedToken: await encryptBackupSecret("ghp_tag_test", "test-cold-backup-secret-key-256bit"),
    encryptedRefreshToken: null,
    tokenExpiresAt: null,
    dirty: true,
    dirtySince: now,
    lastRevBackedUp: 0,
    lastBackedUpAt: null,
    lastCommitSha: null,
    lastRemoteSha: null,
    lastBackedUpSource: null,
    nextBackupAt: null,
    lastError: null,
    retryCount: 0,
  };
  const tagOnlyFetch: typeof fetch = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      return Response.json({
        sha: "sha_legacy_unsorted",
        encoding: "base64",
        content: Buffer.from(legacyUnsortedRemote, "utf8").toString("base64"),
      });
    }
    if (method === "PUT") {
      tagOnlyPutCalls++;
      return Response.json({ commit: { sha: "should_not_happen" }, content: { sha: "nope" } });
    }
    return new Response("unexpected", { status: 500 });
  };
  const tagOnlyRun = await executeColdBackupSync({
    record: tagOnlyRec,
    localSource: legacyUnsortedRemote,
    currentRev: 1,
    mode: "connect_merge",
    env: { BACKUP_ENCRYPTION_KEY: "test-cold-backup-secret-key-256bit" },
    nowMs: now,
    fetchImpl: tagOnlyFetch,
  });
  assert(
    tagOnlyRun.result.ok && tagOnlyRun.result.action === "unchanged" && tagOnlyPutCalls === 0,
    "connect_merge must NOT push a spurious tag-reordering commit when semantically identical",
  );

  // Real edit on top of legacy unsorted remote must report ONLY the real edit in commit message
  const withNewMark = `${legacyUnsortedRemote}\n@ROM.8.28\n  mark gold #route-bible [date 2026-12-17]\n`;
  const realMarkCommit = buildColdBackupCommitMessage(legacyUnsortedRemote, withNewMark, "study.leaf");
  assert(
    realMarkCommit.hasChanges &&
      realMarkCommit.message.split("\n")[0] === "Mark Rom 8:28 (gold)" &&
      realMarkCommit.message.includes("+ mark gold @ROM.8.28 #route-bible") &&
      !realMarkCommit.message.includes("@ACT.20.7") &&
      !realMarkCommit.message.includes("@HEB.12"),
    `real mark commit must describe only ROM.8.28 (got: ${realMarkCommit.message})`,
  );

  // Recoloring an existing mark must show update (`gold -> blue`) rather than delete + add
  const recoloredMark = withNewMark.replace("mark gold #route-bible [date 2026-12-17]", "mark blue #route-bible [date 2026-12-17]");
  const recolorCommit = buildColdBackupCommitMessage(withNewMark, recoloredMark, "study.leaf");
  assert(
    recolorCommit.message.split("\n")[0] === "Update mark Rom 8:28 (gold -> blue)",
    `recolored mark commit must show style change (got: ${recolorCommit.message})`,
  );

  // Multi-chapter reading schedule session must collapse consecutive chapters cleanly
  const withReads = [
    legacyUnsortedRemote,
    "@GEN.1\n  read 2026-12-17 [plan \"M'Cheyne\"]",
    "@GEN.2\n  read 2026-12-17 [plan \"M'Cheyne\"]",
    "@GEN.3\n  read 2026-12-17 [plan \"M'Cheyne\"]",
    "@PSA.1\n  read 2026-12-17 [plan \"M'Cheyne\"]",
    "",
  ].join("\n");
  const readsCommit = buildColdBackupCommitMessage(legacyUnsortedRemote, withReads, "study.leaf");
  assert(
    readsCommit.message.split("\n")[0] === "Read Gen 1-3, Ps 1 (M'Cheyne)",
    `multi-chapter read commit must collapse ranges cleanly (got: ${readsCommit.message})`,
  );

  // Single note added + edited must include concise excerpt in subject
  const withNote = `${legacyUnsortedRemote}\n@ROM.8.28\n  note:\n    - God works all things together for good\n`;
  const noteAddCommit = buildColdBackupCommitMessage(legacyUnsortedRemote, withNote, "study.leaf");
  assert(
    noteAddCommit.message.split("\n")[0] === "Note Rom 8:28: God works all things together for good",
    `note add commit must include excerpt (got: ${noteAddCommit.message})`,
  );
  const withEditedNote = withNote.replace("God works all things together for good", "Sovereign grace in every trial");
  const noteEditCommit = buildColdBackupCommitMessage(withNote, withEditedNote, "study.leaf");
  assert(
    noteEditCommit.message.split("\n")[0] === "Edit note Rom 8:28: Sovereign grace in every trial",
    `note edit commit must show edit + excerpt (got: ${noteEditCommit.message})`,
  );

  // Mixed session must produce concise delta summary + itemized body
  const withMixed = `${withNewMark}\n@ROM.8.28\n  note "Providence in suffering"\n@GEN.1\n  read 2026-12-17\n`;
  const mixedCommit = buildColdBackupCommitMessage(legacyUnsortedRemote, withMixed, "study.leaf");
  assert(
    mixedCommit.message.split("\n")[0]!.startsWith("Study: +1 mark, +1 note, +1 read") &&
      mixedCommit.message.split("\n")[0]!.length <= 72 &&
      mixedCommit.message.includes("+ mark gold @ROM.8.28") &&
      mixedCommit.message.includes('+ note @ROM.8.28: "Providence in suffering"') &&
      mixedCommit.message.includes("+ read @GEN.1 (2026-12-17)"),
    `mixed session commit must summarize delta and list items (got: ${mixedCommit.message})`,
  );

  // Library rename only
  const renamedDoc = legacyUnsortedRemote.replace('title "DPS Prim Library"', 'title "Dylan Study Bible"');
  const renameCommit = buildColdBackupCommitMessage(legacyUnsortedRemote, renamedDoc, "study.leaf");
  assert(
    renameCommit.message.split("\n")[0] === 'Rename library to "Dylan Study Bible"',
    `library rename commit must state new title (got: ${renameCommit.message})`,
  );
  const afterAlarmSnapRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/snapshot", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  const afterAlarmSnap = (await afterAlarmSnapRes.json()) as {
    leafSource: string;
    coldBackup?: { connected: boolean; dirty: boolean; lastCommitSha: string | null };
  };
  assert(afterAlarmSnap.leafSource.includes("@PSA.119.105"), "UserLeafDO must adopt merged external GitHub mark");
  assert(afterAlarmSnap.coldBackup?.connected && !afterAlarmSnap.coldBackup.dirty, "coldBackup must be clean after alarm");

  // 10b-ii. Ensure neither route.bible nor external clients can trigger fruitless formatting commits!
  const cleanRevBeforeNoop = userEngine.currentRev();
  const commitsBeforeNoop = mockGitHubRepo.commitCount;
  scheduledAlarms.set(userId, null);

  // (a) External client sends /api/me/sync with reordered whitespace/tags/blocks -> 0 semantic changes
  const reorderedExternalSource = `${afterAlarmSnap.leafSource.replace(/\n\n/g, "\n\n\n")}\n`;
  const noopSyncRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/sync", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "noop-external-format-sync-1",
        source: reorderedExternalSource,
        baseSource: afterAlarmSnap.leafSource,
      }),
    }),
    workerEnv,
  );
  assert(noopSyncRes.status === 200, "formatting-only external sync must return 200");
  const noopSyncJson = (await noopSyncRes.json()) as { strategy?: string; rev?: number };
  assert(
    noopSyncJson.strategy === "unchanged" && userEngine.currentRev() === cleanRevBeforeNoop,
    "formatting-only external sync must not bump rev",
  );
  assert(
    scheduledAlarms.get(userId) === null,
    "formatting-only external sync must not schedule cold backup alarm",
  );

  // (b) route.bible sends no-op /api/me/mutate (already-logged read & removing nonexistent mark)
  const noopMutRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "noop-route-bible-mut-1",
        ops: [
          { op: "read.set", refs: ["ROM.8"], date: "2026-12-16", plan: "Bible in a Year", done: true },
          { op: "mark.remove", refs: ["GEN.50.20"] },
        ],
      }),
    }),
    workerEnv,
  );
  assert(noopMutRes.status === 200, "no-op route.bible mutate must return 200");
  assert(
    userEngine.currentRev() === cleanRevBeforeNoop && scheduledAlarms.get(userId) === null,
    "no-op route.bible mutate must not bump rev or schedule cold backup alarm",
  );

  // (c) Re-importing identical .leaf content via /api/me/import must not mark dirty or schedule alarm
  const noopImportRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/import?filename=study.leaf", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "text/plain; charset=utf-8",
      },
      body: afterAlarmSnap.leafSource,
    }),
    workerEnv,
  );
  assert(noopImportRes.status === 200, "no-op re-import must return 200");
  assert(
    userEngine.currentRev() === cleanRevBeforeNoop && scheduledAlarms.get(userId) === null,
    "no-op re-import must not bump rev or schedule cold backup alarm",
  );

  // (d) Legacy /v2/events sending an already-identical highlight color must not mark cold backup dirty
  const noopV2Res = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/events", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        events: [
          {
            id: "ev_noop_same_highlight_1234",
            ts: now + 5,
            app: "route.bible",
            kind: "highlight.set",
            ref: "EPH.2.8",
            tags: [],
            data: { color: "green" },
          },
        ],
      }),
    }),
    workerEnv,
  );
  assert(noopV2Res.status === 200, "no-op /v2/events highlight.set must return 200");
  assert(
    scheduledAlarms.get(userId) === null,
    "no-op /v2/events highlight.set must not schedule cold backup alarm",
  );
  assert(
    mockGitHubRepo.commitCount === commitsBeforeNoop,
    "none of the formatting/no-op client writes may create a Git commit",
  );

  const disconnectBackupRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/backup/github", {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(disconnectBackupRes.status === 200, "DELETE /api/me/backup/github must disconnect cleanly");
  assert(scheduledAlarms.get(userId) === null, "disconnecting cold backup must cancel DO alarm");

  // 10b. Reading Circles (/v2/circles*): create, public invite preview, checkoff, mirror from /api/me/mutate, list, delete
  const createCircleRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/circles", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        planId: "bible-in-a-year",
        planName: "The Bible in a Year",
        startDate: "2026-01-01",
        displayName: "Dylan",
        initialCompletedDates: ["2026-12-15"],
      }),
    }),
    workerEnv,
  );
  assert(createCircleRes.status === 201, "POST /v2/circles must create a circle");
  const createdCircle = ((await createCircleRes.json()) as {
    circle: { id: string; inviteCode: string; checksByDate: Record<string, string[]>; members: Array<{ displayName: string }> };
  }).circle;
  assert(createdCircle.id.startsWith("rc_") && createdCircle.members.length === 1, "created circle must have owner member");
  assert(createdCircle.checksByDate["2026-12-15"]?.includes(userId), "initial completed dates must seed circle checks");

  const invitePreviewRes = await workerDefault.fetch(
    new Request(`https://account.route.bible/v2/circles/invite/${createdCircle.inviteCode}`),
    workerEnv,
  );
  assert(invitePreviewRes.status === 200, "GET /v2/circles/invite/:code must work unauthenticated");
  const invitePreview = ((await invitePreviewRes.json()) as { invite: { planName: string; creatorName: string } }).invite;
  assert(invitePreview.planName === "The Bible in a Year" && invitePreview.creatorName === "Dylan", "invite preview must match circle");

  const mirrorMutRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        opId: "circle-mirror-op-1",
        ops: [],
        sidecarEvents: [
          {
            id: "ev_circlemirror12345678",
            ts: now + 10,
            app: "route.bible",
            kind: "schedule.day.set",
            ref: null,
            tags: [],
            data: { planId: "bible-in-a-year", date: "2026-12-17", done: true },
          },
        ],
      }),
    }),
    workerEnv,
  );
  assert(mirrorMutRes.status === 200, "POST /api/me/mutate with schedule.day.set must succeed");

  const listCirclesRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/circles", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(listCirclesRes.status === 200, "GET /v2/circles must list user circles");
  const listedCircles = ((await listCirclesRes.json()) as {
    circles: Array<{ id: string; checksByDate: Record<string, string[]> }>;
  }).circles;
  assert(
    listedCircles.length === 1 && Boolean(listedCircles[0]?.checksByDate["2026-12-17"]?.includes(userId)),
    "schedule.day.set sidecar event must mirror into reading_circle_checks",
  );

  // 10c. Mini-Public Profiles & Avatars (/v2/profile*, /v2/profiles/:handle*, /u/:handle/avatar)
  const webpStub = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, 0x20, 0x18, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d,
    0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const putAvatarRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profile/avatar", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "image/webp",
      },
      body: webpStub,
    }),
    workerEnv,
  );
  assert(putAvatarRes.status === 200, "PUT /v2/profile/avatar must store WebP avatar");

  const putProfileRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profile", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        handle: "dpshde",
        displayName: "Dylan Shade",
        isPublic: true,
        nudgeContact: "+15025551234",
      }),
    }),
    workerEnv,
  );
  assert(putProfileRes.status === 200, "PUT /v2/profile must save public profile + nudge contact");
  const savedProfile = ((await putProfileRes.json()) as {
    profile: { handle: string; avatarUrl: string | null };
    nudgeContact: string | null;
  });
  assert(
    savedProfile.profile.handle === "dpshde" &&
      Boolean(savedProfile.profile.avatarUrl?.startsWith("/u/dpshde/avatar?v=")) &&
      savedProfile.nudgeContact === "+15025551234",
    "saved profile must return handle, versioned avatarUrl, and normalized nudgeContact",
  );

  // Public avatar must succeed unauthenticated on both /v2/profiles/:handle/avatar (web proxy) and /u/:handle/avatar (iOS)
  const pubAvatarV2 = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profiles/dpshde/avatar?v=1"),
    workerEnv,
  );
  assert(
    pubAvatarV2.status === 200 &&
      pubAvatarV2.headers.get("content-type") === "image/webp" &&
      pubAvatarV2.headers.get("cache-control")?.includes("immutable") === true,
    "GET /v2/profiles/:handle/avatar must serve public image/webp unauthenticated",
  );
  const pubAvatarShort = await workerDefault.fetch(
    new Request("https://account.route.bible/u/dpshde/avatar?v=1"),
    workerEnv,
  );
  assert(
    pubAvatarShort.status === 200 && pubAvatarShort.headers.get("content-type") === "image/webp",
    "GET /u/:handle/avatar must serve public image/webp unauthenticated for iOS",
  );

  const pubProfileRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profiles/dpshde?today=2026-12-17"),
    workerEnv,
  );
  assert(pubProfileRes.status === 200, "GET /v2/profiles/:handle must succeed unauthenticated");
  const pubProfile = ((await pubProfileRes.json()) as {
    profile: { handle: string; avatarUrl: string | null; activePlans: Array<{ planId: string; daysCompleted: number }> };
  }).profile;
  assert(
    pubProfile.handle === "dpshde" &&
      Boolean(pubProfile.avatarUrl?.startsWith("/u/dpshde/avatar?v=")) &&
      pubProfile.activePlans.some((p) => p.planId === "bible-in-a-year" && p.daysCompleted >= 2),
    "public profile must include avatarUrl and merged circle reading plan progress",
  );

  const putContactRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profile/contact", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ nudgeContact: "dylan@example.com" }),
    }),
    workerEnv,
  );
  assert(putContactRes.status === 200, "PUT /v2/profile/contact must update nudge contact");
  const contactBody = (await putContactRes.json()) as { nudgeContact: string | null };
  assert(contactBody.nudgeContact === "dylan@example.com", "nudge contact must accept email");

  // 11. Account deletion wipes D1 (including profile & avatar) + DO
  const delAcctRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/account", {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(delAcctRes.status === 200, "DELETE /api/me/account must succeed");
  const avatarAfterDel = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profiles/dpshde/avatar"),
    workerEnv,
  );
  assert(avatarAfterDel.status === 404, "deleted account avatar must return 404");
  const afterDel = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/leaf", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(afterDel.status === 401, "deleted account token must be rejected");

  console.log(`✓ Interleaf donated auth + UserLeafDO verification passed (${passed} assertions).`);
}

await run();
