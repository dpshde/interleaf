#!/usr/bin/env bun
/**
 * End-to-end Bun SQLite verification suite for Interleaf's donated auth layer
 * (`worker/auth/*`), per-user `.leaf` Durable Object (`worker/user-leaf.ts`),
 * live WebSocket broadcast payloads, 1-click `.jsonl` import, Proofs/Schedule
 * thin sidecar, and `/v2/*` transition compatibility.
 */
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import zlib from "node:zlib";
import { handleAuthAndOAuth, type AuthEnv, type D1DatabaseLike, type D1PreparedStatementLike } from "../worker/auth/auth";
import { makeLiveShareToken, makeToken, newUserId, sha256B64u, sha256Hex, validateOAuthClient } from "../worker/auth/clients";
import type { DurableObjectNamespaceLike, DurableObjectStubLike, SqlStorageLike } from "../worker/auth/types";
import {
  decodeUtf8Base64,
  decryptBackupSecret,
  encodeUtf8Base64,
  encryptBackupSecret,
  executeColdBackupPush,
  fetchColdBackupCommitDiff,
} from "../worker/cold-backup";
import { applyLeafMutations, createInitialUserLeaf, projectUserSnapshot, userActorFromName } from "../worker/user-leaf-codec";
import { PRESETS } from "../src/core/presets";
import { UserLeafDO, UserLeafEngine } from "../worker/user-leaf";
import { canonicalizeDocumentWasm, describeLeafCommitWasm, setWorkerWasmInstanceForTest } from "../worker/wasm";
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
    "0007_ssh_keys.sql",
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
  leafRev: number;
  leafChanged: boolean;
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
  const wsUpgrades: Array<{ userId: string; protocol: string; scopes: string[]; rev: number }> = [];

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
          broadcast: ({ rev, leafRev, leafChanged, actor, snapshot }) => {
            broadcasts.push({
              userId,
              rev,
              leafRev,
              leafChanged,
              actor,
              leafSource: snapshot.leafSource,
              readsCount: snapshot.reads.length,
              highlightsCount: snapshot.highlights.length,
            });
          },
          acceptWebSocket: (_request, meta, snapshot) => {
            wsUpgrades.push({
              userId: meta.userId,
              protocol: meta.protocol,
              scopes: meta.scopes,
              rev: snapshot.rev,
            });
            return new Response(JSON.stringify({ upgraded: true, protocol: meta.protocol, rev: snapshot.rev }), {
              status: 200,
              headers: { "content-type": "application/json" },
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
  return { ns, engines, broadcasts, closedTags, scheduledAlarms, wsUpgrades };
}

async function run() {
  const db = createBunD1();
  const { ns, engines, broadcasts, closedTags, scheduledAlarms, wsUpgrades } = createUserLeafNamespace({
    coldBackupEnv: { BACKUP_ENCRYPTION_KEY: "test-cold-backup-secret-key-256bit" },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("api.github.com/repos/dpshde/study-backup/contents/study.leaf")) {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          const parsedUrl = new URL(url);
          const refParam = parsedUrl.searchParams.get("ref");
          if (refParam && mockGitHubRepo.snapshotsBySha.has(refParam)) {
            const snapContent = mockGitHubRepo.snapshotsBySha.get(refParam)!;
            return Response.json({
              sha: `blob_${refParam}`,
              encoding: "base64",
              content: Buffer.from(snapContent, "utf8").toString("base64"),
            });
          }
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
          const prevCommitSha = mockGitHubRepo.commits[0]?.sha ?? null;
          const commitSha = `${mockGitHubRepo.commitCount}`.padStart(7, "0") + "abcdef0123456789";
          mockGitHubRepo.sha = `sha_${mockGitHubRepo.commitCount}`;
          mockGitHubRepo.lastMessage = body.message ?? "";
          mockGitHubRepo.snapshotsBySha.set(commitSha, mockGitHubRepo.content);
          mockGitHubRepo.commits.unshift({
            sha: commitSha,
            html_url: `https://github.com/dpshde/study-backup/commit/${commitSha}`,
            parents: prevCommitSha ? [{ sha: prevCommitSha }] : [],
            commit: {
              message: mockGitHubRepo.lastMessage,
              author: { name: "dpshde", date: "2026-12-16T12:00:00Z" },
            },
          });
          return Response.json({
            commit: { sha: commitSha },
            content: { sha: mockGitHubRepo.sha },
          });
        }
      }
      if (url.includes("api.github.com/repos/dpshde/study-backup/commits")) {
        return Response.json(mockGitHubRepo.commits);
      }
      return new Response("unexpected fetch", { status: 500 });
    }) as typeof fetch,
  });
  const mockGitHubRepo: {
    content: string | null;
    sha: string;
    commitCount: number;
    lastMessage: string;
    snapshotsBySha: Map<string, string>;
    commits: Array<{
      sha: string;
      html_url: string;
      parents: Array<{ sha: string }>;
      commit: { message: string; author: { name: string; date: string } };
    }>;
  } = {
    content: null,
    sha: "",
    commitCount: 0,
    lastMessage: "",
    snapshotsBySha: new Map(),
    commits: [],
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
  assert(initialLeaf.includes("by human:Dylan"), "initial .leaf must include human:<name> actor");

  // Spaced human display names preserve spacing & casing and quote canonically in `.leaf`
  const spacedActor = userActorFromName("Dylan Shade", "u_spaced");
  assert(spacedActor === "human:Dylan Shade", `userActorFromName must preserve spaces (got ${spacedActor})`);
  const spacedLeaf = createInitialUserLeaf("Dylan Shade", spacedActor, "2026-12-20");
  assert(
    spacedLeaf.includes('title "Dylan Shade"') && spacedLeaf.includes('by human:"Dylan Shade"'),
    `createInitialUserLeaf must quote spaced actor:\n${spacedLeaf}`,
  );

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

  // 10a. Native Interleaf iOS OAuth 2.1 + PKCE (`interleaf-ios` -> `interleaf://oauth/callback`)
  const iosMeta = validateOAuthClient("interleaf-ios", "interleaf://oauth/callback");
  assert(
    iosMeta?.id === "interleaf-ios" && iosMeta?.name === "Interleaf",
    "interleaf-ios with interleaf://oauth/callback must validate as Interleaf",
  );
  assert(
    validateOAuthClient("evil-client", "interleaf://oauth/callback") === null,
    "unknown client_id must be rejected for interleaf://oauth/callback",
  );
  const iosVerifier = "interleafIosPkceVerifier0123456789abcdefghijklmnopqrstuvwxyz";
  const iosChallenge = await sha256B64u(iosVerifier);
  const iosAuthGetUrl =
    `https://account.route.bible/oauth/authorize?client_id=interleaf-ios` +
    `&redirect_uri=${encodeURIComponent("interleaf://oauth/callback")}` +
    `&response_type=code&scope=${encodeURIComponent("read leaf:write")}` +
    `&code_challenge=${encodeURIComponent(iosChallenge)}&code_challenge_method=S256&state=rb_ios_state_1234`;
  const iosAuthGetJson = await handleAuthAndOAuth(
    new Request(iosAuthGetUrl, { headers: { accept: "application/json" } }),
    authEnv,
  );
  assert(iosAuthGetJson?.status === 200, "GET /oauth/authorize JSON for interleaf-ios must succeed");
  const iosAuthMeta = (await iosAuthGetJson!.json()) as { client?: { id: string; name: string } };
  assert(
    iosAuthMeta.client?.id === "interleaf-ios" && iosAuthMeta.client?.name === "Interleaf",
    "GET /oauth/authorize JSON must identify interleaf-ios as Interleaf",
  );
  const iosAuthGetHtml = await handleAuthAndOAuth(new Request(iosAuthGetUrl), authEnv);
  assert(iosAuthGetHtml?.status === 200, "GET /oauth/authorize HTML for interleaf-ios must succeed");
  const iosAuthHtmlText = await iosAuthGetHtml!.text();
  assert(
    iosAuthHtmlText.includes("Connect Interleaf") && !iosAuthHtmlText.includes("CONNECTION ERROR"),
    "GET /oauth/authorize HTML for interleaf-ios must render Interleaf consent page",
  );
  const iosAuthPost = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "interleaf-ios",
        redirect_uri: "interleaf://oauth/callback",
        scope: "read leaf:write",
        code_challenge: iosChallenge,
        code_challenge_method: "S256",
        state: "rb_ios_state_1234",
        approve: true,
      }),
    }),
    authEnv,
  );
  assert(iosAuthPost?.status === 200, "POST /oauth/authorize for interleaf-ios must succeed");
  const iosAuthOut = (await iosAuthPost!.json()) as { redirect_to: string };
  assert(
    iosAuthOut.redirect_to.startsWith("interleaf://oauth/callback?"),
    "interleaf-ios authorize redirect must target interleaf://oauth/callback",
  );
  const iosCode = new URL(iosAuthOut.redirect_to).searchParams.get("code")!;
  const iosTokRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: iosCode,
        redirect_uri: "interleaf://oauth/callback",
        client_id: "interleaf-ios",
        code_verifier: iosVerifier,
      }),
    }),
    authEnv,
  );
  assert(iosTokRes?.status === 200, "POST /oauth/token for interleaf-ios must succeed");
  const iosTokJson = (await iosTokRes!.json()) as { access_token: string; refresh_token: string };
  assert(iosTokJson.access_token.startsWith(`sv2.${userId}.`), "interleaf-ios access token must be sv2");
  // Revoke the extra interleaf-ios grant so downstream grant-count assertions stay exact
  const iosRevokeRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants/self", {
      method: "DELETE",
      headers: { authorization: `Bearer ${iosTokJson.access_token}` },
    }),
    workerEnv,
  );
  assert(iosRevokeRes.status === 200, "DELETE /api/me/grants/self for interleaf-ios must succeed");

  // 10b. Obsidian plugin OAuth 2.1 + PKCE (`interleaf-obsidian` -> `obsidian://interleaf-auth`)
  const obsMeta = validateOAuthClient("interleaf-obsidian", "obsidian://interleaf-auth");
  assert(
    obsMeta?.id === "interleaf-obsidian" && obsMeta?.name === "Interleaf (Obsidian)",
    "interleaf-obsidian with obsidian://interleaf-auth must validate as Interleaf (Obsidian)",
  );
  assert(
    validateOAuthClient("evil-client", "obsidian://interleaf-auth") === null,
    "unknown client_id must be rejected for obsidian://interleaf-auth",
  );
  const obsVerifier = "interleafObsidianPkceVerifier0123456789abcdefghijklmnopqrstuvwxyz";
  const obsChallenge = await sha256B64u(obsVerifier);
  const obsAuthPost = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "interleaf-obsidian",
        redirect_uri: "obsidian://interleaf-auth",
        scope: "read leaf:write",
        code_challenge: obsChallenge,
        code_challenge_method: "S256",
        state: "obs_state_1234",
        approve: true,
      }),
    }),
    authEnv,
  );
  assert(obsAuthPost?.status === 200, "POST /oauth/authorize for interleaf-obsidian must succeed");
  const obsAuthOut = (await obsAuthPost!.json()) as { redirect_to: string };
  assert(
    obsAuthOut.redirect_to.startsWith("obsidian://interleaf-auth?"),
    "interleaf-obsidian authorize redirect must target obsidian://interleaf-auth",
  );
  const obsCode = new URL(obsAuthOut.redirect_to).searchParams.get("code")!;
  const obsTokRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: obsCode,
        redirect_uri: "obsidian://interleaf-auth",
        client_id: "interleaf-obsidian",
        code_verifier: obsVerifier,
      }),
    }),
    authEnv,
  );
  assert(obsTokRes?.status === 200, "POST /oauth/token for interleaf-obsidian must succeed");
  const obsTokJson = (await obsTokRes!.json()) as { access_token: string; refresh_token: string };
  assert(obsTokJson.access_token.startsWith(`sv2.${userId}.`), "interleaf-obsidian access token must be sv2");
  const obsRevokeRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants/self", {
      method: "DELETE",
      headers: { authorization: `Bearer ${obsTokJson.access_token}` },
    }),
    workerEnv,
  );
  assert(obsRevokeRes.status === 200, "DELETE /api/me/grants/self for interleaf-obsidian must succeed");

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

  // Simulate an external Git edit landing on GitHub before the DO alarm fires.
  // Because GitHub integration is strictly one-way backup-only (DO -> GitHub),
  // DO remains the sole primary source of truth and must NOT pull/merge remote edits back into DO!
  mockGitHubRepo.content = `${mockGitHubRepo.content}\n@PSA.119.105\n  mark purple\n`;
  mockGitHubRepo.sha = "sha_external_cli_edit";

  // Fire UserLeafDO.alarm() -> must commit DO's authoritative study.leaf one-way to GitHub without pulling @PSA.119.105 into DO!
  const userEngine = engines.get(userId)!;
  const alarmOutcome = await userEngine.handleAlarm();
  assert(alarmOutcome?.ok === true, "UserLeafDO.alarm() must succeed");
  assert(mockGitHubRepo.commitCount === 2, "DO alarm must commit study.leaf one-way to GitHub");
  assert(
    Boolean(mockGitHubRepo.content?.includes("@ROM.8") && !mockGitHubRepo.content?.includes("@PSA.119.105")),
    "one-way backup alarm must push DO's authoritative study.leaf without adopting external GitHub edits",
  );

  // Pull action must be rejected because GitHub integration is exclusively backup-only
  const pullRejectRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/backup/github/run", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ action: "pull" }),
    }),
    workerEnv,
  );
  assert(pullRejectRes.status === 400, "POST /api/me/backup/github/run with action=pull must be rejected (400)");

  // Read-only backup history log endpoint must return recent commits
  const historyRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/backup/github/history", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(historyRes.status === 200, "GET /api/me/backup/github/history must return 200");
  const historyJson = (await historyRes.json()) as {
    ok: boolean;
    commits: Array<{
      sha: string;
      shortSha: string;
      parentSha: string | null;
      message: string;
      htmlUrl: string;
      diff?: { hunks: Array<{ header: string; lines: Array<{ kind: string; text: string }> }>; added: number; removed: number; truncated: number } | null;
    }>;
  };
  assert(
    historyJson.ok &&
      historyJson.commits.length === 2 &&
      historyJson.commits[0]!.shortSha.length === 7 &&
      historyJson.commits[0]!.parentSha === historyJson.commits[1]!.sha &&
      Boolean(historyJson.commits[0]!.diff && historyJson.commits[0]!.diff.hunks.length > 0),
    "GET /api/me/backup/github/history must return read-only commit log with precomputed inline diff",
  );

  // Read-only inline diff endpoint must return cached compact diff directly from DO SQLite (0 GitHub fetches) and reject bad SHAs
  const latestCommit = historyJson.commits[0]!;
  const diffRes = await workerDefault.fetch(
    new Request(
      `https://account.route.bible/api/me/backup/github/diff?sha=${encodeURIComponent(latestCommit.sha)}&parent=${encodeURIComponent(latestCommit.parentSha ?? "")}`,
      { headers: { authorization: `Bearer ${ownerToken}` } },
    ),
    workerEnv,
  );
  assert(diffRes.status === 200, "GET /api/me/backup/github/diff must return 200");
  const diffJson = (await diffRes.json()) as {
    ok: boolean;
    sha: string;
    cached?: boolean;
    diff?: { hunks: Array<{ header: string; lines: Array<{ kind: string; text: string }> }>; added: number; removed: number; truncated: number };
  };
  const addedDiffLines = (diffJson.diff?.hunks ?? []).flatMap((h) => h.lines.filter((l) => l.kind === "add").map((l) => l.text));
  assert(
    diffJson.ok &&
      diffJson.sha === latestCommit.sha &&
      diffJson.cached === true &&
      addedDiffLines.some((l) => l.includes('plan "Bible in a Year"')),
    "GET /api/me/backup/github/diff must return cached compact diff hunks from DO SQLite",
  );

  const badDiffRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/backup/github/diff?sha=not-a-sha!", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(badDiffRes.status === 400, "GET /api/me/backup/github/diff must reject invalid SHA (400)");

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

  const tagOnlyDiff = describeLeafCommitWasm(legacyUnsortedRemote, canonicalSortedLocal, "study.leaf");
  assert(tagOnlyDiff.totalChanges === 0, "tag-order-only differences must produce 0 semantic changes");

  // UTF-8 Base64 codec round-trip (including Greek, Hebrew, em-dash, and >100 KB multi-chunk payloads)
  const unicodeLeaf = `title "Romans 8 — πνεῦμα (G4151) & חֶסֶד (H2617)"\nv11n eng\nby human:dylan\n`;
  assert(
    decodeUtf8Base64(encodeUtf8Base64(unicodeLeaf)) === unicodeLeaf,
    "cold-backup UTF-8 base64 codec preserves Greek, Hebrew, and em-dash UTF-8",
  );
  const largeLeafPayload = unicodeLeaf.repeat(1800);
  assert(
    decodeUtf8Base64(encodeUtf8Base64(largeLeafPayload)) === largeLeafPayload,
    "cold-backup UTF-8 base64 codec handles multi-chunk >100 KB .leaf files",
  );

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
  const tagOnlyRun = await executeColdBackupPush({
    record: tagOnlyRec,
    localSource: legacyUnsortedRemote,
    currentRev: 1,
    env: { BACKUP_ENCRYPTION_KEY: "test-cold-backup-secret-key-256bit" },
    nowMs: now,
    fetchImpl: tagOnlyFetch,
  });
  assert(
    tagOnlyRun.result.ok && tagOnlyRun.result.action === "unchanged" && tagOnlyPutCalls === 0,
    "one-way backup must NOT push a spurious tag-reordering commit when semantically identical",
  );
  assert(
    !("lastBackedUpSource" in tagOnlyRun.record),
    "StoredColdBackupRecord must not persist write-only full-file lastBackedUpSource copies in SQLite leaf_meta",
  );

  // Real edit on top of legacy unsorted remote must report ONLY the real edit in commit message
  const withNewMark = `${legacyUnsortedRemote}\n@ROM.8.28\n  mark gold #route-bible [date 2026-12-17]\n`;
  const realMarkCommit = describeLeafCommitWasm(legacyUnsortedRemote, withNewMark, "study.leaf");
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
  const recolorCommit = describeLeafCommitWasm(withNewMark, recoloredMark, "study.leaf");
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
  const readsCommit = describeLeafCommitWasm(legacyUnsortedRemote, withReads, "study.leaf");
  assert(
    readsCommit.message.split("\n")[0] === "Read Gen 1-3, Ps 1 (M'Cheyne)",
    `multi-chapter read commit must collapse ranges cleanly (got: ${readsCommit.message})`,
  );

  // Single note added + edited must include concise excerpt in subject
  const withNote = `${legacyUnsortedRemote}\n@ROM.8.28\n  note:\n    - God works all things together for good\n`;
  const noteAddCommit = describeLeafCommitWasm(legacyUnsortedRemote, withNote, "study.leaf");
  assert(
    noteAddCommit.message.split("\n")[0] === "Note Rom 8:28: God works all things together for good",
    `note add commit must include excerpt (got: ${noteAddCommit.message})`,
  );
  const withEditedNote = withNote.replace("God works all things together for good", "Sovereign grace in every trial");
  const noteEditCommit = describeLeafCommitWasm(withNote, withEditedNote, "study.leaf");
  assert(
    noteEditCommit.message.split("\n")[0] === "Edit note Rom 8:28: Sovereign grace in every trial",
    `note edit commit must show edit + excerpt (got: ${noteEditCommit.message})`,
  );

  // Mixed session must produce concise delta summary + itemized body
  const withMixed = `${withNewMark}\n@ROM.8.28\n  note "Providence in suffering"\n@GEN.1\n  read 2026-12-17\n`;
  const mixedCommit = describeLeafCommitWasm(legacyUnsortedRemote, withMixed, "study.leaf");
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
  const renameCommit = describeLeafCommitWasm(legacyUnsortedRemote, renamedDoc, "study.leaf");
  assert(
    renameCommit.message.split("\n")[0] === 'Rename library to "Dylan Study Bible"',
    `library rename commit must state new title (got: ${renameCommit.message})`,
  );

  // Header `by` / `date` changes must NOT emit phantom +N/-N storms on inherited entries
  const reauthoredHeader = legacyUnsortedRemote.replace("by human:dylan", "by human:dylan-shade");
  const reauthorCommit = describeLeafCommitWasm(legacyUnsortedRemote, reauthoredHeader, "study.leaf");
  assert(
    reauthorCommit.subject === "Update by" && reauthorCommit.totalChanges === 1,
    `1-line header by change must report only header change (got: ${reauthorCommit.message})`,
  );
  const datedDoc = legacyUnsortedRemote.replace("by human:dylan\n", "by human:dylan\ndate 2026-12-20\n");
  const datedCommit = describeLeafCommitWasm(legacyUnsortedRemote, datedDoc, "study.leaf");
  assert(
    datedCommit.subject === "Update date" && datedCommit.totalChanges === 1,
    `adding header date must not emit ghost changes on untouched entries (got: ${datedCommit.message})`,
  );

  // >1 MB GitHub file blob fallback on fetchColdBackupCommitDiff
  let fetchedGitBlob = false;
  const blobDiffRes = await fetchColdBackupCommitDiff({
    record: tagOnlyRec,
    sha: "aaaa111122223333",
    parentSha: "0000111122223333",
    env: { BACKUP_ENCRYPTION_KEY: "test-cold-backup-secret-key-256bit" },
    nowMs: now,
    fetchImpl: (async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/contents/study.leaf?ref=aaaa111122223333")) {
        return Response.json({ sha: "blob_cur_99", content: "", encoding: "none" });
      }
      if (u.includes("/contents/study.leaf?ref=0000111122223333")) {
        return Response.json({
          sha: "blob_prev_98",
          encoding: "base64",
          content: encodeUtf8Base64(legacyUnsortedRemote),
        });
      }
      if (u.includes("/git/blobs/blob_cur_99")) {
        fetchedGitBlob = true;
        return Response.json({ encoding: "base64", content: encodeUtf8Base64(withNewMark) });
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch,
  });
  assert(
    blobDiffRes.ok && fetchedGitBlob && blobDiffRes.currentSource === withNewMark,
    "fetchColdBackupCommitDiff must fall back to /git/blobs/{sha} for >1 MB snapshots",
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
  assert(!afterAlarmSnap.leafSource.includes("@PSA.119.105"), "UserLeafDO must NOT adopt external GitHub edits (backup-only)");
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

  // 10b. Legacy route.bible social paths (/v2/circles*, /v2/profile*, /v2/profiles/*, /u/:handle/avatar):
  // - Standalone Interleaf (no ROUTE_BIBLE binding) returns 410 cleanly without any social tables.
  // - With ROUTE_BIBLE bound, forwards to https://route.bible/api/* and /u/:handle/avatar preserving auth,
  //   mirrors schedule.day.set events, and triggers /api/social/account cleanup on account deletion.
  const standaloneCirclesRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/circles", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(standaloneCirclesRes.status === 410, "standalone Interleaf without ROUTE_BIBLE must return 410 on /v2/circles");

  const forwardedCalls: Array<{ method: string; path: string; auth: string | null; body: string }> = [];
  const workerEnvWithBridge = {
    ...workerEnv,
    ROUTE_BIBLE: {
      fetch: async (input: Request | string) => {
        const req = typeof input === "string" ? new Request(input) : input;
        const u = new URL(req.url);
        const bodyText = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
        forwardedCalls.push({
          method: req.method,
          path: `${u.pathname}${u.search}`,
          auth: req.headers.get("authorization"),
          body: bodyText,
        });
        if (u.pathname === "/u/dpshde/avatar") {
          return new Response("webp-bytes", {
            status: 200,
            headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable" },
          });
        }
        return Response.json({ forwarded: true, path: u.pathname });
      },
    },
  };

  const bridgeCirclesRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/circles", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnvWithBridge,
  );
  assert(bridgeCirclesRes.status === 200, "GET /v2/circles must forward cleanly when ROUTE_BIBLE is bound");
  assert(
    forwardedCalls.at(-1)?.path === "/api/circles" &&
      forwardedCalls.at(-1)?.auth === `Bearer ${ownerToken}`,
    "GET /v2/circles must rewrite to /api/circles preserving Authorization header",
  );

  const bridgeProfileRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/profiles/dpshde?today=2026-12-17"),
    workerEnvWithBridge,
  );
  assert(bridgeProfileRes.status === 200, "GET /v2/profiles/:handle must forward cleanly");
  assert(
    forwardedCalls.at(-1)?.path === "/api/profiles/dpshde?today=2026-12-17",
    "GET /v2/profiles/:handle must rewrite to /api/profiles/:handle preserving query",
  );

  const bridgeAvatarRes = await workerDefault.fetch(
    new Request("https://account.route.bible/u/dpshde/avatar?v=1"),
    workerEnvWithBridge,
  );
  assert(
    bridgeAvatarRes.status === 200 && bridgeAvatarRes.headers.get("content-type") === "image/webp",
    "GET /u/:handle/avatar must forward cleanly for legacy iOS builds",
  );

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
    workerEnvWithBridge,
  );
  assert(mirrorMutRes.status === 200, "POST /api/me/mutate with schedule.day.set must succeed");
  assert(
    forwardedCalls.at(-1)?.method === "POST" && forwardedCalls.at(-1)?.path === "/api/circles/sync-events",
    "schedule.day.set sidecar event must forward to route.bible /api/circles/sync-events",
  );

  // 10c-v1. Minimal Public Client API (`/v1/leaf`), PATs, `leaf:propose` strict blame,
  //         ETag/If-Match 3-way merge ring buffer, stateless URL-as-client_id OAuth, and standalone WASM wrapper.

  // (a) Mint Personal Access Tokens (PATs) for read, propose, and write scopes
  const readPatRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "cli-readonly", scopes: ["leaf:read"], ttlDays: 30 }),
    }),
    workerEnv,
  );
  assert(readPatRes.status === 201, "owner POST /api/me/grants must mint leaf:read PAT");
  const readPat = (await readPatRes.json()) as { id: string; token: string; clientId: string; scopes: string[] };
  assert(
    readPat.token.startsWith(`sv2.${userId}.`) && readPat.clientId === "pat:cli-readonly",
    "minted PAT must be self-routing sv2 with pat: clientId",
  );

  // Non-owner token cannot mint PATs
  const forbiddenPatMint = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants", {
      method: "POST",
      headers: { authorization: `Bearer ${readPat.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "escalate", scopes: ["leaf:write"] }),
    }),
    workerEnv,
  );
  assert(forbiddenPatMint.status === 403, "non-owner token must not mint PATs");

  const proposePatRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "study-agent", scopes: ["leaf:propose"] }),
    }),
    workerEnv,
  );
  assert(proposePatRes.status === 201, "owner must mint leaf:propose PAT");
  const proposePat = (await proposePatRes.json()) as { id: string; token: string };

  const writePatRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/grants", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "obsidian-sync", scopes: ["leaf:write"] }),
    }),
    workerEnv,
  );
  assert(writePatRes.status === 201, "owner must mint leaf:write PAT");
  const writePat = (await writePatRes.json()) as { id: string; token: string };

  // (b) GET /v1/leaf, HEAD /v1/leaf, ETag + If-None-Match (304), and GET /v1/leaf?q=
  const v1Get0 = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}` },
    }),
    workerEnv,
  );
  assert(v1Get0.status === 200, "GET /v1/leaf must succeed with leaf:read PAT");
  assert(
    v1Get0.headers.get("access-control-expose-headers")?.toLowerCase().includes("etag"),
    "CORS must expose ETag header for third-party web clients",
  );
  const etag0 = v1Get0.headers.get("etag") ?? "";
  assert(/^"\d+"$/.test(etag0), `GET /v1/leaf must return quoted integer ETag (got: ${etag0})`);
  const leafBeforeV1 = await v1Get0.text();
  assert(leafBeforeV1.includes('title "Dylan"') && leafBeforeV1.includes("by human:Dylan"), "GET /v1/leaf must return user .leaf text");

  const v1Head0 = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "HEAD",
      headers: { authorization: `Bearer ${readPat.token}` },
    }),
    workerEnv,
  );
  assert(v1Head0.status === 200 && v1Head0.headers.get("etag") === etag0 && (await v1Head0.text()) === "", "HEAD /v1/leaf must return ETag with empty body");

  const v1NotMod = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}`, "if-none-match": etag0 },
    }),
    workerEnv,
  );
  assert(v1NotMod.status === 304 && v1NotMod.headers.get("etag") === etag0, "If-None-Match must return 304 Not Modified");

  const v1QueryRes = await workerDefault.fetch(
    new Request(`https://account.route.bible/v1/leaf?q=${encodeURIComponent('reads where plan ~ "Year"')}`, {
      headers: { authorization: `Bearer ${readPat.token}` },
    }),
    workerEnv,
  );
  assert(v1QueryRes.status === 200 && v1QueryRes.headers.get("etag") === etag0, "GET /v1/leaf?q= must return 200 + ETag");
  const v1QueryJson = (await v1QueryRes.json()) as { ok: boolean; items: Array<{ ref: string }> };
  assert(v1QueryJson.ok && v1QueryJson.items.some((i) => i.ref === "GEN.1"), "GET /v1/leaf?q= must evaluate Part II query");

  const v1Query304 = await workerDefault.fetch(
    new Request(`https://account.route.bible/v1/leaf?q=${encodeURIComponent("notes")}`, {
      headers: { authorization: `Bearer ${readPat.token}`, "if-none-match": etag0 },
    }),
    workerEnv,
  );
  assert(v1Query304.status === 304, "GET /v1/leaf?q= with matching If-None-Match must return 304");

  const v1BadQuery = await workerDefault.fetch(
    new Request(`https://account.route.bible/v1/leaf?q=${encodeURIComponent("invalid !!! query")}`, {
      headers: { authorization: `Bearer ${readPat.token}` },
    }),
    workerEnv,
  );
  assert(v1BadQuery.status === 400, "invalid ?q= query must return 400");

  // leaf:read cannot PATCH or PUT
  const readOnlyPatch = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${readPat.token}`, "content-type": "text/plain" },
      body: "by ai:helper\n\n@ROM.8.28\n  note \"Should fail\"\n",
    }),
    workerEnv,
  );
  assert(readOnlyPatch.status === 403, "leaf:read token must be denied PATCH /v1/leaf");

  const v1GetJson = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}`, accept: "application/json" },
    }),
    workerEnv,
  );
  assert(
    v1GetJson.status === 200 &&
      v1GetJson.headers.get("etag") === etag0 &&
      (v1GetJson.headers.get("vary") ?? "").toLowerCase().includes("accept"),
    "GET /v1/leaf with Accept: application/json must return parsed AST + ETag + Vary: Accept",
  );
  const v1Ast = (await v1GetJson.json()) as {
    rev: number;
    header: { title: string | null; by: string | null };
    artifacts: Array<{ kind: string }>;
  };
  assert(
    v1Ast.header.title === "Dylan" && v1Ast.header.by === "human:Dylan" && v1Ast.artifacts.length > 0,
    "GET /v1/leaf JSON AST must expose header and parsed artifacts",
  );

  const v1GetMd = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}`, accept: "text/markdown" },
    }),
    workerEnv,
  );
  assert(
    v1GetMd.status === 200 &&
      v1GetMd.headers.get("etag") === etag0 &&
      (v1GetMd.headers.get("content-type") ?? "").includes("text/markdown"),
    "GET /v1/leaf with Accept: text/markdown must return clean Markdown + ETag",
  );
  assert((await v1GetMd.text()).includes("# Dylan"), "Markdown negotiation must render document title");

  // Sidecar-only writes (Proofs SRS) must NOT change /v1/leaf ETag or emit leafChanged: true
  const srsSidecarRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v2/events", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          {
            id: "ev_srs_etag_isolation_1234",
            ts: now + 99,
            app: "proofs",
            kind: "srs.reviewed",
            ref: "ROM.8.1",
            tags: [],
            data: { cardKey: "ROM.8.1#text", rating: 4 },
          },
        ],
      }),
    }),
    workerEnv,
  );
  assert(srsSidecarRes.status === 200, "Proofs SRS sidecar event must succeed");
  assert(broadcasts[broadcasts.length - 1]!.leafChanged === false, "sidecar-only write must set leafChanged: false");
  const v1Still304 = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}`, "if-none-match": etag0 },
    }),
    workerEnv,
  );
  assert(v1Still304.status === 304 && v1Still304.headers.get("etag") === etag0, "sidecar writes must NOT bust /v1/leaf ETag or 304 cache");

  // Trusted leaf:write PAT may PATCH a short fragment without repeating `by human:...`
  const headerlessWritePatch = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain" },
      body: "@MAT.5.3\n  mark green\n",
    }),
    workerEnv,
  );
  assert(headerlessWritePatch.status === 200, "leaf:write PATCH without by header must default to owner actor");
  const headerlessProposePatch = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain" },
      body: "@MAT.5.4\n  note \"Missing by header\"\n",
    }),
    workerEnv,
  );
  assert(headerlessProposePatch.status === 422, "leaf:propose PATCH without explicit by ai:*/source:* header must still fail with 422 E001");

  // (c) PATCH /v1/leaf with leaf:propose PAT: enforces strict ai:*/source:* unverified provenance + preserves owner header
  const proposeHumanBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain" },
      body: "by human:dylan\n\n@ROM.8.28\n  mark gold\n",
    }),
    workerEnv,
  );
  assert(proposeHumanBlocked.status === 403, "leaf:propose must reject by human:* fragments");

  const proposeVerifiedBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain" },
      body: "by ai:study-agent\n\n@ROM.8.28\n  xref -> GEN.50.20 [rel parallel, verified human:dylan 2026-12-16]\n",
    }),
    workerEnv,
  );
  assert(proposeVerifiedBlocked.status === 403, "leaf:propose must reject pre-verified artifacts");

  const proposePutBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain", "if-match": etag0 },
      body: leafBeforeV1,
    }),
    workerEnv,
  );
  assert(proposePutBlocked.status === 403, "leaf:propose must be denied PUT /v1/leaf");

  const proposeMutateBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/mutate", {
      method: "POST",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "application/json" },
      body: JSON.stringify({ opId: "propose-mut-blocked", ops: [{ op: "mark.set", refs: ["ROM.8.28"], style: "gold" }] }),
    }),
    workerEnv,
  );
  assert(proposeMutateBlocked.status === 403, "leaf:propose must be denied legacy /api/me/mutate");

  // Validation error (E004 invalid verse bound) returns 422 with diagnostics
  const patchInvalidVerse = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain" },
      body: "by ai:study-agent\n\n@ROM.13.15\n  note \"Out of bounds\"\n",
    }),
    workerEnv,
  );
  assert(patchInvalidVerse.status === 422, "invalid verse bound must return 422 on PATCH /v1/leaf");
  const patchInvalidJson = (await patchInvalidVerse.json()) as { diagnostics: Array<{ code: string }> };

  // Strict condition on leaf:propose: unrecognized [meta] (W004) fails 422 so agents cannot hallucinate metadata
  const proposeUnknownMetaBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${proposePat.token}`, "content-type": "text/plain" },
      body: "by ai:study-agent\n\n@ROM.8.28\n  mark gold [lemma G2631]\n",
    }),
    workerEnv,
  );
  assert(
    proposeUnknownMetaBlocked.status === 422,
    "leaf:propose must reject unrecognized [meta] (W004) with 422",
  );
  assert(patchInvalidJson.diagnostics.some((d) => d.code === "E004"), "422 response must include E004 diagnostic");

  // Valid AI proposal succeeds, preserves owner header, and respects Idempotency-Key
  const aiFragment = 'by ai:study-agent\n\n@ROM.8.28\n  xref -> GEN.50.20 [rel parallel]\n  note "Providence across covenants." #providence\n';
  const patchOk = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${proposePat.token}`,
        "content-type": "text/plain; charset=utf-8",
        "idempotency-key": "v1-ai-proposal-1",
      },
      body: aiFragment,
    }),
    workerEnv,
  );
  assert(patchOk.status === 200, "valid AI PATCH /v1/leaf must succeed");
  const etagAfterPatch = patchOk.headers.get("etag") ?? "";
  const patchOkJson = (await patchOk.json()) as { ok: boolean; rev: number; changed: boolean; added: number };
  assert(patchOkJson.ok && patchOkJson.changed && patchOkJson.added === 2 && etagAfterPatch !== etag0, "PATCH must advance ETag and report 2 added artifacts");

  const patchDup = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${proposePat.token}`,
        "content-type": "text/plain; charset=utf-8",
        "idempotency-key": "v1-ai-proposal-1",
      },
      body: aiFragment,
    }),
    workerEnv,
  );
  const patchDupJson = (await patchDup.json()) as { duplicate?: boolean; changed: boolean };
  assert(patchDup.status === 200 && patchDupJson.duplicate === true && !patchDupJson.changed, "replayed Idempotency-Key must return duplicate without bumping rev");

  const leafAfterPatch = await (
    await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", { headers: { authorization: `Bearer ${readPat.token}` } }),
      workerEnv,
    )
  ).text();
  assert(
    leafAfterPatch.includes('title "Dylan"') &&
      leafAfterPatch.includes("by human:Dylan") &&
      leafAfterPatch.includes("by ai:study-agent") &&
      leafAfterPatch.includes("@ROM.8.28"),
    "PATCH /v1/leaf must preserve owner title/by header while appending attributed AI proposals",
  );

  // (d) PUT /v1/leaf: 428 missing If-Match, fast-forward replace, server-side 3-way merge via leaf_revs, 412 on unknown rev
  const putNoIfMatch = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain" },
      body: leafAfterPatch,
    }),
    workerEnv,
  );
  assert(putNoIfMatch.status === 428, "PUT /v1/leaf without If-Match must return 428 Precondition Required");

  const putBadBlame = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain", "if-match": etagAfterPatch },
      body: "by ai:bot\nstatus verified\n@ROM.8.1\n  mark gold\n",
    }),
    workerEnv,
  );
  assert(putBadBlame.status === 422, "PUT /v1/leaf must reject E003 strict blame with 422");

  // Fast-forward PUT adds a human note at @PHP.4.6
  const localEditedA = `${leafAfterPatch}\n@PHP.4.6\n  note "Do not be anxious."\n`;
  const putFf = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain", "if-match": etagAfterPatch },
      body: localEditedA,
    }),
    workerEnv,
  );
  assert(putFf.status === 200, "fast-forward PUT /v1/leaf must succeed");
  const etagAfterPutFf = putFf.headers.get("etag") ?? "";
  const putFfJson = (await putFf.json()) as { strategy: string; changed: boolean };
  assert(putFfJson.changed && putFfJson.strategy === "fast-forward" && etagAfterPutFf !== etagAfterPatch, "fast-forward PUT must bump ETag");

  // Concurrent client B (still on etagAfterPatch!) sends PUT adding @COL.3.16 -> server 3-way merges via leaf_revs!
  const localEditedB = `${leafAfterPatch}\n@COL.3.16\n  mark blue\n`;
  const putConcurrent = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain", "if-match": etagAfterPatch },
      body: localEditedB,
    }),
    workerEnv,
  );
  assert(putConcurrent.status === 200, "concurrent PUT with recent If-Match must 3-way merge server-side");
  const etagAfterConcurrent = putConcurrent.headers.get("etag") ?? "";
  const putConcurrentJson = (await putConcurrent.json()) as { ok: boolean; merged?: boolean; source?: string };
  assert(
    putConcurrentJson.ok &&
      putConcurrentJson.merged === true &&
      typeof putConcurrentJson.source === "string" &&
      putConcurrentJson.source.includes("@PHP.4.6") &&
      putConcurrentJson.source.includes("@COL.3.16"),
    "server-merged PUT must return merged: true and authoritative source so client never clobbers concurrent edits on next PUT",
  );
  const leafAfterConcurrent = await (
    await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", { headers: { authorization: `Bearer ${readPat.token}` } }),
      workerEnv,
    )
  ).text();
  assert(
    leafAfterConcurrent.includes("@PHP.4.6") && leafAfterConcurrent.includes("@COL.3.16"),
    "server-side 3-way merge on PUT must preserve both concurrent @PHP.4.6 and @COL.3.16 edits",
  );

  // Unknown/too-old If-Match returns 412 Precondition Failed with current .leaf + ETag
  const putStale = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: { authorization: `Bearer ${writePat.token}`, "content-type": "text/plain", "if-match": '"999999"' },
      body: localEditedB,
    }),
    workerEnv,
  );
  assert(putStale.status === 412 && putStale.headers.get("etag") === etagAfterConcurrent, "unknown If-Match must return 412 + current ETag");
  const staleBody = await putStale.text();
  assert(staleBody.includes("@PHP.4.6") && staleBody.includes("@COL.3.16"), "412 body must return current remote .leaf for local WASM merge");

  // (e) Read-only WebSocket poke upgrade on GET /v1/leaf
  const wsBefore = wsUpgrades.length;
  const v1WsRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: {
        upgrade: "websocket",
        "sec-websocket-protocol": `interleaf-poke-v1, token.${readPat.token}`,
      },
    }),
    workerEnv,
  );
  assert(
    v1WsRes.status === 200 &&
      wsUpgrades.length === wsBefore + 1 &&
      wsUpgrades[wsUpgrades.length - 1]!.protocol === "interleaf-poke-v1",
    "GET /v1/leaf with Upgrade: websocket must negotiate interleaf-poke-v1",
  );

  // (f) Importing a standalone source:tsk .leaf layer must NOT overwrite owner header
  const tskImportRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/import?filename=tsk.leaf", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "text/plain" },
      body: 'title "TSK Overlay"\nby source:tsk\n\n@GEN.1.1\n  xref -> JHN.1.1 [rel parallel]\n',
    }),
    workerEnv,
  );
  assert(tskImportRes.status === 200, "standalone source:tsk .leaf import must succeed");
  const leafAfterTsk = await (
    await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", { headers: { authorization: `Bearer ${readPat.token}` } }),
      workerEnv,
    )
  ).text();
  assert(
    leafAfterTsk.includes('title "Dylan"') &&
      leafAfterTsk.includes("by human:Dylan") &&
      leafAfterTsk.includes("by source:tsk"),
    "importing a .leaf overlay must preserve owner title/by header while attributing imported artifacts",
  );

  // (g) Stateless URL-as-client_id OAuth 2.1 + PKCE for external third-party apps
  const extChallenge = await sha256B64u("external-client-pkce-verifier-0123456789abcdefghijk");
  const extConsentRes = await handleAuthAndOAuth(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=${encodeURIComponent("https://greekreader.app")}&redirect_uri=${encodeURIComponent("https://greekreader.app/oauth/cb")}&response_type=code&scope=${encodeURIComponent("leaf:read leaf:propose")}&code_challenge=${extChallenge}&code_challenge_method=S256&state=extstate12345`,
    ),
    authEnv,
  );
  assert(extConsentRes?.status === 200, "stateless URL-as-client_id OAuth GET must render consent screen");
  const extConsentHtml = await extConsentRes!.text();
  assert(
    extConsentHtml.includes("greekreader.app") &&
      extConsentHtml.includes("leaf:propose") &&
      extConsentHtml.toLowerCase().includes("cannot edit or delete your notes"),
    "OAuth consent screen must display third-party host and leaf:propose guardrails",
  );

  // Mismatched origin or non-URL client_id must be rejected
  const extMismatchRes = await handleAuthAndOAuth(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=${encodeURIComponent("https://greekreader.app")}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&response_type=code&scope=leaf:read&code_challenge=${extChallenge}&code_challenge_method=S256&state=extstate12345`,
      { headers: { accept: "application/json" } },
    ),
    authEnv,
  );
  assert(extMismatchRes?.status === 400, "cross-origin redirect_uri mismatch must fail with 400 invalid_client");

  const extBareIdRes = await handleAuthAndOAuth(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=evil&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&response_type=code&scope=leaf:read&code_challenge=${extChallenge}&code_challenge_method=S256&state=extstate12345`,
      { headers: { accept: "application/json" } },
    ),
    authEnv,
  );
  assert(extBareIdRes?.status === 400, "non-URL client_id for unknown external HTTPS origin must be rejected");

  const extApproveRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "https://greekreader.app",
        redirect_uri: "https://greekreader.app/oauth/cb",
        scope: "leaf:read leaf:propose",
        code_challenge: extChallenge,
        code_challenge_method: "S256",
        state: "extstate12345",
        approve: true,
      }),
    }),
    authEnv,
  );
  assert(extApproveRes?.status === 200, "external URL-as-client_id OAuth approval must succeed");
  const extCode = new URL(((await extApproveRes!.json()) as { redirect_to: string }).redirect_to).searchParams.get("code")!;
  const extTokRes = await handleAuthAndOAuth(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: extCode,
        redirect_uri: "https://greekreader.app/oauth/cb",
        client_id: "https://greekreader.app",
        code_verifier: "external-client-pkce-verifier-0123456789abcdefghijk",
      }),
    }),
    authEnv,
  );
  assert(extTokRes?.status === 200, "external OAuth PKCE code exchange must succeed");
  const extTok = (await extTokRes!.json()) as { access_token: string };
  const extPatchRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PATCH",
      headers: { authorization: `Bearer ${extTok.access_token}`, "content-type": "text/plain" },
      body: 'by source:greekreader\n\n@JHN.1.1\n  note "Logos (G3056)" #greek\n',
    }),
    workerEnv,
  );
  assert(extPatchRes.status === 200, "external OAuth leaf:propose client must patch source:* artifacts to /v1/leaf");

  // (h) Standalone zero-dependency WASM wrapper (`scripts/interleaf-core.mjs`) round-trip
  const { loadInterleaf } = await import("../scripts/interleaf-core.mjs");
  const ilCore = await loadInterleaf(readFileSync(resolve(ROOT, "src/core/interleaf_wasm.wasm")));
  const parsedSample = ilCore.parse(leafAfterConcurrent);
  assert(parsedSample.diagnostics.length === 0 && parsedSample.artifacts.length > 0, "interleaf-core.mjs parse must succeed");
  const queriedSample = ilCore.query(leafAfterConcurrent, "notes where ref in PHP.4");
  assert(queriedSample.ok && queriedSample.items.length === 1, "interleaf-core.mjs query must match @PHP.4.6");
  assert(ilCore.validateWhere("ref in ROM.8") === null, "interleaf-core.mjs validateWhere must accept valid where expr");
  assert(typeof ilCore.canonicalize(leafAfterConcurrent) === "string", "interleaf-core.mjs canonicalize must return string");

  // (i) OpenAPI 3.1.0, RFC 9728 / RFC 8414 / stateless RFC 7591 DCR, and Hosted Streamable HTTP MCP (`/mcp`)
  const openApiRes = await workerDefault.fetch(
    new Request("https://account.route.bible/openapi.json"),
    workerEnv,
  );
  assert(
    openApiRes.status === 200 &&
      (openApiRes.headers.get("content-type") ?? "").includes("application/openapi+json") &&
      openApiRes.headers.get("access-control-allow-origin") === "*",
    "GET /openapi.json must return OpenAPI 3.1 JSON with open CORS",
  );
  const openApiDoc = (await openApiRes.json()) as {
    openapi: string;
    servers: Array<{ url: string }>;
    paths: Record<string, unknown>;
  };
  assert(
    openApiDoc.openapi === "3.1.0" &&
      openApiDoc.servers[0]?.url === "https://account.route.bible" &&
      Boolean(openApiDoc.paths["/v1/leaf"]) &&
      Boolean(openApiDoc.paths["/mcp"]) &&
      Boolean(openApiDoc.paths["/oauth/register"]) &&
      Boolean(openApiDoc.paths["/.well-known/oauth-protected-resource"]),
    "GET /openapi.json must bind active origin and declare /v1/leaf, /mcp, /oauth/register, and RFC 9728 metadata",
  );
  const docsOpenApiRes = await workerDefault.fetch(
    new Request("https://interleaf.bible/docs/openapi.json"),
    workerEnv,
  );
  const docsOpenApiDoc = (await docsOpenApiRes.json()) as { servers: Array<{ url: string }> };
  assert(
    docsOpenApiRes.status === 200 && docsOpenApiDoc.servers[0]?.url === "https://interleaf.bible",
    "GET /docs/openapi.json must bind to request origin",
  );
  const wwwRedirectRes = await workerDefault.fetch(
    new Request("https://www.interleaf.bible/docs?q=mark"),
    workerEnv,
  );
  assert(
    wwwRedirectRes.status === 301 &&
      wwwRedirectRes.headers.get("location") === "https://interleaf.bible/docs?q=mark",
    "www.interleaf.bible must 301 redirect to canonical https://interleaf.bible",
  );

  // RFC 8414 & RFC 9728 metadata discovery
  const asMetaRes = await workerDefault.fetch(
    new Request("https://account.route.bible/.well-known/oauth-authorization-server"),
    workerEnv,
  );
  const asMeta = (await asMetaRes.json()) as {
    registration_endpoint?: string;
    client_id_metadata_document_supported?: boolean;
  };
  assert(
    asMetaRes.status === 200 &&
      asMeta.registration_endpoint === "https://account.route.bible/oauth/register" &&
      asMeta.client_id_metadata_document_supported === true,
    "RFC 8414 metadata must advertise registration_endpoint and client_id_metadata_document_supported",
  );

  for (const prPath of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const prRes = await workerDefault.fetch(new Request(`https://account.route.bible${prPath}`), workerEnv);
    const prJson = (await prRes.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    assert(
      prRes.status === 200 &&
        prJson.resource === "https://account.route.bible/mcp" &&
        prJson.authorization_servers.includes("https://account.route.bible") &&
        prJson.scopes_supported.includes("leaf:propose"),
      `RFC 9728 ${prPath} must advertise /mcp resource and authorization_servers`,
    );
  }

  // Stateless RFC 7591 Dynamic Client Registration (HTTPS, loopback, Cursor, and invalid redirect rejection)
  const dcrHttpsRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      }),
    }),
    workerEnv,
  );
  const dcrHttps = (await dcrHttpsRes.json()) as { client_id: string; token_endpoint_auth_method: string };
  assert(
    dcrHttpsRes.status === 201 &&
      dcrHttps.client_id === "https://claude.ai" &&
      dcrHttps.token_endpoint_auth_method === "none",
    "POST /oauth/register must derive deterministic HTTPS origin client_id",
  );
  // Verify derived client_id + long encrypted MCP state passes GET /oauth/authorize
  const mcpState = "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..mcp_state_token_1234567890=+/";
  const dcrAuthCheck = await handleAuthAndOAuth(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=${encodeURIComponent(dcrHttps.client_id)}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&response_type=code&scope=${encodeURIComponent("leaf:read leaf:propose")}&code_challenge=${extChallenge}&code_challenge_method=S256&state=${encodeURIComponent(mcpState)}`,
      { headers: { accept: "application/json" } },
    ),
    authEnv,
  );
  assert(dcrAuthCheck?.status === 200, "stateless DCR HTTPS client_id must validate cleanly at /oauth/authorize");

  const dcrLoopRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Code",
        redirect_uris: ["http://127.0.0.1:53123/callback"],
      }),
    }),
    workerEnv,
  );
  const dcrLoop = (await dcrLoopRes.json()) as { client_id: string };
  assert(dcrLoopRes.status === 201 && dcrLoop.client_id === "mcp:claude-code", "DCR loopback must derive mcp:<slug>");

  const dcrCursorRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Cursor",
        redirect_uris: ["cursor://anysphere.cursor-retrieval/oauth/user-mcp/callback"],
      }),
    }),
    workerEnv,
  );
  const dcrCursor = (await dcrCursorRes.json()) as { client_id: string };
  assert(dcrCursorRes.status === 201 && dcrCursor.client_id === "mcp:cursor", "DCR Cursor URI must derive mcp:cursor");
  const cursorAuthCheck = await handleAuthAndOAuth(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=${encodeURIComponent(dcrCursor.client_id)}&redirect_uri=${encodeURIComponent("cursor://anysphere.cursor-retrieval/oauth/user-mcp/callback")}&response_type=code&scope=leaf:read&code_challenge=${extChallenge}&code_challenge_method=S256&state=cursorstate1234`,
      { headers: { accept: "application/json" } },
    ),
    authEnv,
  );
  assert(cursorAuthCheck?.status === 200, "DCR Cursor client_id must validate cleanly at /oauth/authorize");

  const dcrBadRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
    }),
    workerEnv,
  );
  assert(dcrBadRes.status === 400, "DCR must reject non-loopback HTTP redirect_uri");

  // Unauthenticated POST /mcp must return 401 + RFC 9728 WWW-Authenticate + third-party CORS
  const mcpUnauthRes = await workerDefault.fetch(
    new Request("https://account.route.bible/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://claude.ai" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    }),
    workerEnv,
  );
  const wwwAuth = mcpUnauthRes.headers.get("www-authenticate") ?? "";
  const exposeHdrs = (mcpUnauthRes.headers.get("access-control-expose-headers") ?? "").toLowerCase();
  assert(
    mcpUnauthRes.status === 401 &&
      wwwAuth.includes('resource_metadata="https://account.route.bible/.well-known/oauth-protected-resource"') &&
      mcpUnauthRes.headers.get("access-control-allow-origin") === "*" &&
      exposeHdrs.includes("www-authenticate") &&
      exposeHdrs.includes("mcp-protocol-version"),
    "unauthenticated /mcp must return 401 with RFC 9728 WWW-Authenticate and open CORS headers",
  );

  // Authenticated GET /mcp returns 405 (stateless Streamable HTTP, no SSE stream)
  const mcpGetRes = await workerDefault.fetch(
    new Request("https://account.route.bible/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${proposePat.token}` },
    }),
    workerEnv,
  );
  assert(mcpGetRes.status === 405, "authenticated GET /mcp must return 405 Method Not Allowed");

  const mcpCall = async (token: string, payload: unknown) =>
    workerDefault.fetch(
      new Request("https://account.route.bible/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          origin: "https://claude.ai",
        },
        body: JSON.stringify(payload),
      }),
      workerEnv,
    );

  // Initialize (negotiates 2025-03-26 cleanly) + notification (202)
  const mcpInitRes = await mcpCall(proposePat.token, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", clientInfo: { name: "test-client", version: "1.0" } },
  });
  const mcpInit = (await mcpInitRes.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
  assert(
    mcpInitRes.status === 200 &&
      mcpInit.result.protocolVersion === "2025-03-26" &&
      mcpInitRes.headers.get("mcp-protocol-version") === "2025-03-26" &&
      mcpInitRes.headers.get("access-control-allow-origin") === "*" &&
      mcpInit.result.serverInfo.name === "interleaf",
    "MCP initialize must negotiate protocolVersion and include CORS headers",
  );

  const mcpNotifyRes = await mcpCall(proposePat.token, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert(mcpNotifyRes.status === 202, "MCP notification without id must return 202 Accepted");

  // Batch JSON-RPC request: ping + tools/list
  const mcpBatchRes = await mcpCall(proposePat.token, [
    { jsonrpc: "2.0", id: "p1", method: "ping" },
    { jsonrpc: "2.0", id: "t1", method: "tools/list" },
  ]);
  const mcpBatch = (await mcpBatchRes.json()) as Array<{ id: string; result: { tools?: Array<{ name: string }> } }>;
  assert(
    mcpBatchRes.status === 200 &&
      Array.isArray(mcpBatch) &&
      mcpBatch.length === 2 &&
      (mcpBatch[1]!.result.tools?.length ?? 0) === 7,
    "MCP batch request must return ping and all 7 tools",
  );

  // Resources + Prompts
  const mcpResList = (await (await mcpCall(proposePat.token, { jsonrpc: "2.0", id: 2, method: "resources/list" })).json()) as {
    result: { resources: Array<{ uri: string }> };
  };
  assert(mcpResList.result.resources.length === 3, "MCP must list 3 study resources");

  const mcpResRead = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "leaf://me/study.leaf" },
    })
  ).json()) as { result: { contents: Array<{ text: string; mimeType: string }> } };
  assert(
    mcpResRead.result.contents[0]?.mimeType === "text/plain" &&
      mcpResRead.result.contents[0]!.text.includes("@PHP.4.6"),
    "MCP resources/read leaf://me/study.leaf must return user's .leaf document",
  );

  const mcpPromptGet = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "study_passage", arguments: { ref: "ROM.8.28" } },
    })
  ).json()) as { result: { messages: Array<{ content: { text: string } }> } };
  assert(
    mcpPromptGet.result.messages[0]?.content.text.includes("ROM.8.28"),
    "MCP prompts/get study_passage must include requested ref",
  );

  // Tools: leaf_summary, scoped leaf_read, leaf_query, leaf_validate
  const mcpSummary = (await (
    await mcpCall(proposePat.token, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "leaf_summary", arguments: {} } })
  ).json()) as { result: { isError?: boolean; structuredContent: { etag: string; counts: { notes: number }; provenance: { proposed: number } } } };
  assert(
    !mcpSummary.result.isError &&
      mcpSummary.result.structuredContent.counts.notes >= 1 &&
      mcpSummary.result.structuredContent.provenance.proposed >= 1,
    "MCP leaf_summary must return live counts and proposed provenance stats",
  );

  const mcpScopedRead = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "leaf_read", arguments: { ref: "PHP.4" } },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { count: number } } };
  assert(!mcpScopedRead.result.isError && mcpScopedRead.result.structuredContent.count === 1, "MCP scoped leaf_read must filter to PHP.4");

  const mcpValidateBad = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "leaf_validate", arguments: { source: "by ai:bot\nstatus verified\n@ROM.8.1\n  mark gold\n" } },
    })
  ).json()) as { result: { structuredContent: { valid: boolean; diagnostics: Array<{ code: string }> } } };
  assert(
    mcpValidateBad.result.structuredContent.valid === false &&
      mcpValidateBad.result.structuredContent.diagnostics.some((d) => d.code === "E003"),
    "MCP leaf_validate must detect strict blame E003 without saving",
  );

  // leaf_propose strict blame guardrails under narrow proposePat AND wider writePat
  const mcpProposeOk = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "leaf_propose",
        arguments: {
          actor: "ai:claude-mcp",
          ref: "PSA.1.1",
          kind: "note",
          text: "Blessed progression: walk, stand, sit.",
          tags: ["psalms", "#wisdom"],
          idempotency_key: "mcp-propose-psa1",
        },
      },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { ok: boolean; added: number; etag: string } } };
  assert(
    !mcpProposeOk.result.isError &&
      mcpProposeOk.result.structuredContent.ok &&
      mcpProposeOk.result.structuredContent.added === 1,
    "MCP leaf_propose must append strictly attributed AI note under leaf:propose token",
  );

  // Even with writePat, leaf_propose MUST refuse human:* impersonation or verified stamps
  const mcpProposeForgeHuman = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "leaf_propose",
        arguments: { fragment: 'by human:dylan\n\n@PSA.1.2\n  note "Forged human"\n' },
      },
    })
  ).json()) as { result: { isError?: boolean } };
  assert(mcpProposeForgeHuman.result.isError === true, "MCP leaf_propose must reject by human:* even with leaf:write token");

  const mcpProposeVerified = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "leaf_propose",
        arguments: { fragment: 'by ai:claude\n\n@PSA.1.2\n  note "Sneaky" [verified human:dylan 2026-12-17]\n' },
      },
    })
  ).json()) as { result: { isError?: boolean } };
  assert(mcpProposeVerified.result.isError === true, "MCP leaf_propose must reject pre-verified stamps");

  // Narrow proposePat must be blocked from leaf_put
  const mcpPutDenied = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "leaf_put", arguments: { source: leafAfterConcurrent, if_match: mcpProposeOk.result.structuredContent.etag } },
    })
  ).json()) as { result: { isError?: boolean } };
  assert(mcpPutDenied.result.isError === true, "MCP leaf_put must fail for leaf:propose token");

  // writePat can run leaf_patch and leaf_put with If-Match
  const mcpPatchWrite = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "leaf_patch", arguments: { fragment: '@JAS.1.5\n  note "Ask God for wisdom."\n' } },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { ok: boolean; etag: string } } };
  assert(!mcpPatchWrite.result.isError && mcpPatchWrite.result.structuredContent.ok, "MCP leaf_patch must succeed under leaf:write");

  const mcpQueryPsa = (await (
    await mcpCall(proposePat.token, {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "leaf_query", arguments: { query: "notes where ref in PSA.1" } },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { items: Array<{ blame: { by: string; status: string } }> } } };
  assert(
    !mcpQueryPsa.result.isError &&
      mcpQueryPsa.result.structuredContent.items.length === 1 &&
      mcpQueryPsa.result.structuredContent.items[0]!.blame.by === "ai:claude-mcp" &&
      mcpQueryPsa.result.structuredContent.items[0]!.blame.status === "proposed",
    "MCP leaf_query must return proposed ai:claude-mcp note at PSA.1.1",
  );

  // leaf_put round-trip under leaf:write with current ETag
  const mcpReadFull = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "leaf_read", arguments: { format: "leaf" } },
    })
  ).json()) as { result: { content: Array<{ text: string }>; structuredContent: { etag: string } } };
  const currentLeafText = mcpReadFull.result.content[0]!.text.replace(/^ETag: [^\n]+\n\n/, "");
  const mcpPutOk = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: {
        name: "leaf_put",
        arguments: {
          source: `${currentLeafText}\n@JAS.1.6\n  mark green\n`,
          if_match: mcpReadFull.result.structuredContent.etag,
        },
      },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { ok: boolean; changed: boolean } } };
  assert(
    !mcpPutOk.result.isError && mcpPutOk.result.structuredContent.ok && mcpPutOk.result.structuredContent.changed,
    "MCP leaf_put must commit full document with matching If-Match ETag",
  );

  // Catastrophic-shrink guard (>=20 entries & >=25% drop) on PUT /v1/leaf + MCP leaf_put + pinned pre-shrink backup
  const preGuardRes = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", { headers: { authorization: `Bearer ${writePat.token}` } }),
    workerEnv,
  );
  const preGuardEtag = preGuardRes.headers.get("etag")!;
  const preGuardBody = await preGuardRes.text();
  const bulkAdditions = Array.from({ length: 24 }, (_, i) => `@PSA.119.${i + 1}\n  mark gold\n`).join("\n");
  const bulkLeaf = `${preGuardBody.trimEnd()}\n\n${bulkAdditions}`;
  const bulkPut = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${writePat.token}`,
        "content-type": "text/plain; charset=utf-8",
        "if-match": preGuardEtag,
      },
      body: bulkLeaf,
    }),
    workerEnv,
  );
  assert(bulkPut.status === 200, "expanding archive by 24 marks via PUT /v1/leaf must succeed");
  const bulkEtag = bulkPut.headers.get("etag")!;

  // Truncated PUT without X-Leaf-Allow-Shrink must be rejected with 409 SHRINK_GUARD
  const truncatedLeaf = 'title "Dylan"\nv11n eng\nby human:Dylan\n\n@JAS.1.5\n  mark gold\n';
  const shrinkBlocked = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${writePat.token}`,
        "content-type": "text/plain; charset=utf-8",
        "if-match": bulkEtag,
      },
      body: truncatedLeaf,
    }),
    workerEnv,
  );
  assert(
    shrinkBlocked.status === 409 && shrinkBlocked.headers.get("etag") === bulkEtag,
    `unconfirmed catastrophic shrink must return 409 + current ETag (got ${shrinkBlocked.status})`,
  );
  const shrinkBlockedJson = (await shrinkBlocked.json()) as {
    ok: boolean;
    code?: string;
    previousCount?: number;
    incomingCount?: number;
    droppedCount?: number;
  };
  assert(
    shrinkBlockedJson.ok === false &&
      shrinkBlockedJson.code === "SHRINK_GUARD" &&
      (shrinkBlockedJson.droppedCount ?? 0) >= 24 &&
      shrinkBlockedJson.incomingCount === 1,
    `409 response must carry SHRINK_GUARD telemetry (got ${JSON.stringify(shrinkBlockedJson)})`,
  );

  // MCP leaf_put must also block catastrophic shrink when allow_shrink is omitted
  const mcpShrinkBlocked = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: { name: "leaf_put", arguments: { source: truncatedLeaf, if_match: bulkEtag } },
    })
  ).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert(
    mcpShrinkBlocked.result.isError === true && mcpShrinkBlocked.result.content[0]!.text.includes("SHRINK_GUARD"),
    "MCP leaf_put without allow_shrink must reject catastrophic shrink",
  );

  // Explicit allow_shrink: true commits the shrink AND pins the pre-shrink snapshot outside the sliding ring buffer
  const mcpShrinkAllowed = (await (
    await mcpCall(writePat.token, {
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: { name: "leaf_put", arguments: { source: truncatedLeaf, if_match: bulkEtag, allow_shrink: true } },
    })
  ).json()) as { result: { isError?: boolean; structuredContent: { ok: boolean; etag: string } } };
  assert(
    !mcpShrinkAllowed.result.isError && mcpShrinkAllowed.result.structuredContent.ok,
    "MCP leaf_put with allow_shrink: true must succeed",
  );
  let curShrinkEtag = mcpShrinkAllowed.result.structuredContent.etag;
  const pinnedRightAfter = userEngine.getPreShrinkBackup();
  assert(
    pinnedRightAfter !== null &&
      pinnedRightAfter.entryCount >= 25 &&
      pinnedRightAfter.nextEntryCount === 1 &&
      pinnedRightAfter.source.includes("@PSA.119.24"),
    "UserLeafDO must pin pre-shrink backup snapshot on catastrophic shrink",
  );

  // Perform 6 subsequent edits (exceeding MIN_LEAF_REV_HISTORY = 4); pinned pre-shrink backup must survive intact
  for (let i = 1; i <= 6; i++) {
    const stepPut = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PUT",
        headers: {
          authorization: `Bearer ${writePat.token}`,
          "content-type": "text/plain; charset=utf-8",
          "if-match": curShrinkEtag,
        },
        body: `${truncatedLeaf}\n@PRO.3.${i}\n  mark blue\n`,
      }),
      workerEnv,
    );
    assert(stepPut.status === 200, `follow-up edit ${i} after shrink must succeed`);
    curShrinkEtag = stepPut.headers.get("etag")!;
  }
  const pinnedAfterSixEdits = userEngine.getPreShrinkBackup();
  assert(
    pinnedAfterSixEdits !== null && pinnedAfterSixEdits.source.includes("@PSA.119.24"),
    "pinned pre-shrink backup must survive beyond sliding leaf_revs edits",
  );

  // Restore preGuardBody so downstream assertions see the expected study state
  const restorePut = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${writePat.token}`,
        "content-type": "text/plain; charset=utf-8",
        "if-match": curShrinkEtag,
      },
      body: preGuardBody,
    }),
    workerEnv,
  );
  assert(restorePut.status === 200, "restoring pre-shrink study via PUT /v1/leaf must succeed");

  // Revoke PATs cleanly
  const revokeReadPat = await workerDefault.fetch(
    new Request(`https://account.route.bible/api/me/grants/${readPat.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(revokeReadPat.status === 200, "revoking PAT must succeed");
  const afterPatRevoke = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${readPat.token}` },
    }),
    workerEnv,
  );
  assert(afterPatRevoke.status === 401, "revoked PAT must immediately fail with 401");

  // 10b. Account identity separation (`users.name` vs `.leaf` libraryName), PATCH /auth/me, and OAuth consent avatar + icon sizing
  const curLeafBeforeTitle = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  const curLeafEtag = curLeafBeforeTitle.headers.get("etag")!;
  const curLeafBody = await curLeafBeforeTitle.text();
  const renamedLeafBody = curLeafBody.replace(/^title\s+"[^"]*"/m, 'title "D"');
  const renameLibToD = await workerDefault.fetch(
    new Request("https://account.route.bible/v1/leaf", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "text/plain; charset=utf-8",
        "if-match": curLeafEtag,
      },
      body: renamedLeafBody.includes('title "D"') ? renamedLeafBody : `leaf 0.1\ntitle "D"\n\n@JAS.1.5\n  mark yellow\n`,
    }),
    workerEnv,
  );
  assert(renameLibToD.status === 200, "updating .leaf title to D must succeed");
  const patchMeBad = await workerDefault.fetch(
    new Request("https://account.route.bible/auth/me", {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    }),
    workerEnv,
  );
  assert(patchMeBad.status === 400, "PATCH /auth/me must reject blank display names");
  const patchMeOk = await workerDefault.fetch(
    new Request("https://account.route.bible/auth/me", {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Dylan Shade" }),
    }),
    workerEnv,
  );
  assert(patchMeOk.status === 200, "PATCH /auth/me must update account display name");
  const meAfterRename = (await (
    await workerDefault.fetch(
      new Request("https://account.route.bible/auth/me", {
        headers: { authorization: `Bearer ${ownerToken}` },
      }),
      workerEnv,
    )
  ).json()) as { user: { name: string; email: string | null } };
  assert(
    meAfterRename.user.name === "Dylan Shade",
    `GET /auth/me must return users.name instead of .leaf libraryName (got ${meAfterRename.user.name})`,
  );

  const profileMockCalls: string[] = [];
  const workerEnvWithProfileBridge = {
    ...workerEnv,
    ROUTE_BIBLE: {
      fetch: async (req: Request | string) => {
        const u = new URL(typeof req === "string" ? req : req.url);
        profileMockCalls.push(`${u.pathname}${u.search}`);
        if (u.pathname === "/api/profile") {
          return new Response(
            JSON.stringify({
              profile: {
                handle: "dpshde",
                displayName: "Dylan S.",
                avatarUrl: "/u/dpshde/avatar?v=1797625000",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    },
  };

  const meWithProfileRes = await workerDefault.fetch(
    new Request("https://account.route.bible/auth/me?profile=1", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnvWithProfileBridge,
  );
  const meWithProfile = (await meWithProfileRes.json()) as {
    user: { name: string; avatarUrl?: string | null };
  };
  assert(
    meWithProfileRes.status === 200 &&
      meWithProfile.user.name === "Dylan S." &&
      meWithProfile.user.avatarUrl === "/u/dpshde/avatar?v=1797625000" &&
      profileMockCalls.includes("/api/profile?lite=1"),
    "GET /auth/me?profile=1 must enrich name & avatarUrl via ROUTE_BIBLE /api/profile?lite=1",
  );

  const oauthAvatarRes = await workerDefault.fetch(
    new Request(
      `https://account.route.bible/oauth/authorize?client_id=interleaf&redirect_uri=${encodeURIComponent("https://interleaf.bible/oauth/callback")}&response_type=code&scope=${encodeURIComponent("read leaf:write")}&code_challenge=${encodeURIComponent(iosChallenge)}&code_challenge_method=S256&state=avatar_state_1234`,
      { headers: { cookie: `selah_session=${ownerToken}` } },
    ),
    workerEnvWithProfileBridge,
  );
  const oauthAvatarHtml = await oauthAvatarRes.text();
  assert(
    oauthAvatarRes.status === 200 &&
      oauthAvatarHtml.includes('width="38" height="38"') &&
      oauthAvatarHtml.includes('<img src="/u/dpshde/avatar?v=1797625000"') &&
      oauthAvatarHtml.includes(">Dylan S.<") &&
      oauthAvatarHtml.includes('class="oauth-avatar has-photo"'),
    "GET /oauth/authorize must render optically matched 38x38 route.bible mark, profile avatar photo, and display name",
  );

  // Verify OAuth authorization_code, refresh_token, OAuth-scoped /auth/me?profile=1, and passkey registration
  // all return account display name ("Dylan S."), NEVER the .leaf library title ("D").
  const approveNameRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: "interleaf",
        redirect_uri: "https://interleaf.bible/oauth/callback",
        scope: "read leaf:write",
        code_challenge: iosChallenge,
        code_challenge_method: "S256",
        state: "name_sep_state_1234",
        approve: true,
      }),
    }),
    workerEnv,
  );
  assert(approveNameRes.status === 200, "POST /oauth/authorize for name separation check must succeed");
  const approveNameBody = (await approveNameRes.json()) as { redirect_to: string };
  const approveNameCode = new URL(approveNameBody.redirect_to).searchParams.get("code")!;

  const oauthExchangeRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: approveNameCode,
        redirect_uri: "https://interleaf.bible/oauth/callback",
        client_id: "interleaf",
        code_verifier: iosVerifier,
      }),
    }),
    workerEnv,
  );
  assert(oauthExchangeRes.status === 200, "POST /oauth/token authorization_code must succeed");
  const oauthExchange = (await oauthExchangeRes.json()) as {
    access_token: string;
    refresh_token: string;
    user: { id: string; name: string };
  };
  assert(
    oauthExchange.user.name === "Dylan S.",
    `POST /oauth/token (authorization_code) must return users.name instead of .leaf libraryName (got ${oauthExchange.user.name})`,
  );

  const oauthRefreshRes = await workerDefault.fetch(
    new Request("https://account.route.bible/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: oauthExchange.refresh_token,
        client_id: "interleaf",
      }),
    }),
    workerEnv,
  );
  assert(oauthRefreshRes.status === 200, "POST /oauth/token refresh_token must succeed");
  const oauthRefresh = (await oauthRefreshRes.json()) as {
    access_token: string;
    user: { id: string; name: string };
  };
  assert(
    oauthRefresh.user.name === "Dylan S.",
    `POST /oauth/token (refresh_token) must return users.name instead of .leaf libraryName (got ${oauthRefresh.user.name})`,
  );

  const oauthMeRes = await workerDefault.fetch(
    new Request("https://account.route.bible/auth/me?profile=1", {
      headers: { authorization: `Bearer ${oauthRefresh.access_token}` },
    }),
    workerEnvWithProfileBridge,
  );
  const oauthMe = (await oauthMeRes.json()) as { user: { name: string } };
  assert(
    oauthMeRes.status === 200 && oauthMe.user.name === "Dylan S.",
    `GET /auth/me?profile=1 with OAuth Bearer token must return account display name (got ${oauthMe.user?.name})`,
  );

  const pkOptsRes = await workerDefault.fetch(
    new Request("https://account.route.bible/auth/passkey/register/options", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    }),
    workerEnv,
  );
  const pkOpts = (await pkOptsRes.json()) as { user?: { displayName?: string } };
  assert(
    pkOptsRes.status === 200 && pkOpts.user?.displayName === "Dylan S.",
    `POST /auth/passkey/register/options must default to users.name instead of .leaf libraryName (got ${pkOpts.user?.displayName})`,
  );

  // 10b. Public `PATCH /v1/leaf` (Content-Type: application/json) — comment-preserving structured ops for external & first-party clients
  {
    const hlPatRes = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/grants", {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "external-highlights-app", scopes: ["leaf:read", "highlights:write"], ttlDays: 7 }),
      }),
      workerEnv,
    );
    assert(hlPatRes.status === 201, "must mint highlights:write PAT");
    const hlPat = (await hlPatRes.json()) as { token: string };

    // Seed a commented .leaf file with a mediated capture note via PUT /v1/leaf
    const beforeGet = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        headers: { authorization: `Bearer ${ownerToken}`, accept: "text/plain" },
      }),
      workerEnv,
    );
    const seedEtag = beforeGet.headers.get("etag")!;
    const seededLeaf = [
      "# Keep this header comment",
      'title "External API Study"',
      "v11n eng",
      "by human:dylan",
      "date 2026-12-19",
      "",
      "# Keep this section comment",
      "@ROM.8.1",
      "  mark gold #assurance # keep inline comment",
      '  mark blue "no condemnation" [tr BSB]',
      "  note: #capture [by human:dylan, via tool:capture, date 2026-12-19]",
      "    Handwritten margin reflection.",
      "",
      "@4MA.1.1-3",
      "  note: #dc",
      "    Deuterocanonical anchor.",
      "",
    ].join("\n");
    const putSeed = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PUT",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "text/plain; charset=utf-8",
          "if-match": seedEtag,
        },
        body: seededLeaf,
      }),
      workerEnv,
    );
    assert(putSeed.status === 200, `seed PUT /v1/leaf must succeed, got ${putSeed.status}`);

    // 1. leaf:propose-only token MUST be rejected (403) on JSON PATCH /v1/leaf
    const propJsonRes = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${proposePat.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ops: [{ op: "mark.set", refs: ["ROM.8.1"], style: "green" }] }),
      }),
      workerEnv,
    );
    assert(propJsonRes.status === 403, `leaf:propose token must get 403 on JSON PATCH /v1/leaf, got ${propJsonRes.status}`);

    // 2. highlights:write PAT can mark.set (200) but gets 403 on note.set
    const hlDenied = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${hlPat.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ops: [{ op: "note.set", ref: "ROM.8.1", text: "Should fail" }] }),
      }),
      workerEnv,
    );
    assert(hlDenied.status === 403, `highlights:write PAT must get 403 on note.set, got ${hlDenied.status}`);

    const hlOk = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${hlPat.token}`,
          "content-type": "application/json",
          "idempotency-key": "ext-hl-1",
          accept: "text/plain",
        },
        body: JSON.stringify({
          ops: [{ op: "mark.set", refs: ["ROM.8.1"], style: "green" }],
        }),
      }),
      workerEnv,
    );
    assert(
      hlOk.status === 200 && hlOk.headers.get("x-leaf-strategy") === "ops" && Boolean(hlOk.headers.get("etag")),
      `highlights:write JSON PATCH /v1/leaf must succeed with X-Leaf-Strategy: ops (got ${hlOk.status}, ${hlOk.headers.get("x-leaf-strategy")})`,
    );
    const afterHlText = await hlOk.text();
    assert(
      afterHlText.includes("# Keep this header comment") &&
        afterHlText.includes("# Keep this section comment") &&
        /mark green #assurance(?:\s+\[date \d{4}-\d{2}-\d{2}\])? # keep inline comment/.test(afterHlText) &&
        afterHlText.includes('mark blue "no condemnation"') &&
        afterHlText.includes("via tool:capture") &&
        afterHlText.includes("@4MA.1.1-3"),
      `JSON PATCH /v1/leaf must preserve comments, phrase marks, capture proposals, and DC anchors (got:\n${afterHlText})`,
    );

    // 3. Idempotency-Key deduplication on JSON PATCH /v1/leaf
    const hlDup = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${hlPat.token}`,
          "content-type": "application/json",
          "idempotency-key": "ext-hl-1",
        },
        body: JSON.stringify({ ops: [{ op: "mark.set", refs: ["ROM.8.1"], style: "pink" }] }),
      }),
      workerEnv,
    );
    const hlDupJson = (await hlDup.json()) as { duplicate?: boolean; strategy?: string };
    assert(hlDup.status === 200 && hlDupJson.duplicate === true && hlDupJson.strategy === "duplicate", "JSON PATCH /v1/leaf must deduplicate Idempotency-Key");

    // 4. Plain-text `note.set` (with `text` string), `xref.add`, and `library.rename` via write PAT
    const writeOpsRes = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${writePat.token}`,
          "content-type": "application/json",
          accept: "text/plain",
        },
        body: JSON.stringify({
          ops: [
            { op: "library.rename", name: "Public API Verified" },
            { op: "note.set", ref: "ROM.8.1", text: "Direct plain-text note via public PATCH /v1/leaf." },
            { op: "xref.add", from: "ROM.8.1", to: "ISA.53.5", bidirectional: true, rel: "fulfills" },
          ],
        }),
      }),
      workerEnv,
    );
    assert(writeOpsRes.status === 200 && writeOpsRes.headers.get("x-leaf-strategy") === "ops", "write PAT JSON PATCH /v1/leaf must succeed");
    const afterWriteText = await writeOpsRes.text();
    assert(
      afterWriteText.includes('title "Public API Verified"') &&
        afterWriteText.includes("Direct plain-text note via public PATCH /v1/leaf.") &&
        afterWriteText.includes("Handwritten margin reflection.") &&
        afterWriteText.includes("xref <-> ISA.53.5"),
      `write PAT JSON PATCH /v1/leaf must apply note/xref/rename while preserving capture note (got:\n${afterWriteText})`,
    );

    // 5. Invalid Scripture ref returns 422
    const badRefRes = await workerDefault.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${writePat.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ops: [{ op: "mark.set", refs: ["MAT.99.1"], style: "gold" }] }),
      }),
      workerEnv,
    );
    assert(badRefRes.status === 422, `Invalid ref in JSON PATCH /v1/leaf must return 422, got ${badRefRes.status}`);
  }

  // 11. Account deletion wipes D1 + DO and notifies route.bible social cleanup when ROUTE_BIBLE is bound
  const delAcctRes = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/account", {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnvWithBridge,
  );
  assert(delAcctRes.status === 200, "DELETE /api/me/account must succeed");
  assert(
    forwardedCalls.some((c) => c.method === "DELETE" && c.path === "/api/social/account"),
    "DELETE /api/me/account must trigger route.bible /api/social/account cleanup when ROUTE_BIBLE is bound",
  );
  const afterDel = await workerDefault.fetch(
    new Request("https://account.route.bible/api/me/leaf", {
      headers: { authorization: `Bearer ${ownerToken}` },
    }),
    workerEnv,
  );
  assert(afterDel.status === 401, "deleted account token must be rejected");

  // 12. 404 HTML escaping + page/GitHub API security headers
  const missingAssetsEnv = {
    ...workerEnv,
    ASSETS: { fetch: async () => new Response("not found", { status: 404 }) },
  };
  const xss404Res = await workerDefault.fetch(
    new Request("https://interleaf.bible/missing/'&<img/onerror=1>"),
    missingAssetsEnv,
  );
  const xss404Html = await xss404Res.text();
  assert(xss404Res.status === 404, "unknown path must return 404");
  assert(!xss404Html.includes("<img") && xss404Html.includes("&#39;&amp;"), "404 HTML must escape path characters");
  assert(
    xss404Res.headers.get("x-content-type-options") === "nosniff" &&
      xss404Res.headers.get("x-frame-options") === "DENY" &&
      xss404Res.headers.get("referrer-policy") === "strict-origin-when-cross-origin" &&
      Boolean(xss404Res.headers.get("strict-transport-security")),
    "404 HTML must include browser security headers",
  );
  const ghCfgRes = await workerDefault.fetch(
    new Request("https://interleaf.bible/api/github/config"),
    workerEnv,
  );
  assert(
    ghCfgRes.status === 200 &&
      ghCfgRes.headers.get("x-content-type-options") === "nosniff" &&
      ghCfgRes.headers.get("x-frame-options") === "DENY",
    "/api/github/config must include API security headers",
  );

  // 13. Pre-compressed Open .leaf Library R2 edge route (`/library/catalog.json` & `/library/<path>.leaf`)
  {
    const sampleCatalog = JSON.stringify({
      version: 1,
      bucket: "interleaf-library",
      updatedAt: "2026-12-19T00:00:00Z",
      totals: { packs: 1, files: 1, notes: 1, xrefs: 0, chains: 0, rawBytes: 64, brBytes: 42, gzBytes: 50 },
      packs: [],
    });
    const sampleLeaf = "title \"Geneva\"\nv11n eng\nby source:geneva\n\n@ROM.8.1\n  note:\n    No condemnation.\n";
    const mkStream = (buf: Buffer) =>
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new Uint8Array(buf));
          ctrl.close();
        },
      });
    const r2Store = new Map<string, { buf: Buffer; etag: string }>([
      [
        "catalog.json.br",
        { buf: zlib.brotliCompressSync(Buffer.from(sampleCatalog)), etag: "cat-br-1" },
      ],
      [
        "catalog.json.gz",
        { buf: zlib.gzipSync(Buffer.from(sampleCatalog)), etag: "cat-gz-1" },
      ],
      [
        "helloao/geneva/ROM.leaf.br",
        { buf: zlib.brotliCompressSync(Buffer.from(sampleLeaf)), etag: "gen-br-1" },
      ],
      [
        "helloao/geneva/ROM.leaf.gz",
        { buf: zlib.gzipSync(Buffer.from(sampleLeaf)), etag: "gen-gz-1" },
      ],
    ]);
    const libEnv = {
      ...workerEnv,
      LIBRARY_BUCKET: {
        async get(key: string) {
          const hit = r2Store.get(key);
          if (!hit) return null;
          return { body: mkStream(hit.buf), size: hit.buf.length, httpEtag: hit.etag };
        },
        async head(key: string) {
          const hit = r2Store.get(key);
          if (!hit) return null;
          return { size: hit.buf.length, httpEtag: hit.etag };
        },
      },
    };

    // Brotli-11 negotiation + ETag 304
    const brRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/helloao/geneva/ROM.leaf?download=1", {
        headers: { "accept-encoding": "gzip, deflate, br" },
      }),
      libEnv,
    );
    assert(
      brRes.status === 200 &&
        brRes.headers.get("content-encoding") === "br" &&
        brRes.headers.get("x-interleaf-compression") === "br" &&
        brRes.headers.get("content-disposition") === 'attachment; filename="helloao-geneva-ROM.leaf"',
      "R2 library must serve pre-compressed Brotli with attachment filename when ?download=1",
    );
    const brBytes = Buffer.from(await brRes.arrayBuffer());
    assert(
      zlib.brotliDecompressSync(brBytes).toString("utf8") === sampleLeaf,
      "Brotli-11 response body must decompress byte-for-byte to canonical .leaf",
    );
    const brEtag = brRes.headers.get("etag") ?? "";
    const notModRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/helloao/geneva/ROM.leaf", {
        headers: { "accept-encoding": "br", "if-none-match": brEtag },
      }),
      libEnv,
    );
    assert(notModRes.status === 304, "R2 library must honor If-None-Match 304 per encoding variant");

    // Gzip fallback
    const gzRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/catalog.json", {
        headers: { "accept-encoding": "gzip" },
      }),
      libEnv,
    );
    assert(
      gzRes.status === 200 && gzRes.headers.get("content-encoding") === "gzip",
      "R2 library must serve gzip when client accepts gzip but not br",
    );

    // Plain-text identity fallback (bare curl without Accept-Encoding)
    const plainRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/helloao/geneva/ROM.leaf"),
      libEnv,
    );
    assert(
      plainRes.status === 200 &&
        !plainRes.headers.get("content-encoding") &&
        plainRes.headers.get("x-interleaf-compression") === "identity" &&
        (await plainRes.text()) === sampleLeaf,
      "R2 library must transparently gunzip for clients without Accept-Encoding",
    );

    // Path traversal, excessive depth & invalid extension rejected
    const badPathRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/helloao/..secret.leaf"),
      libEnv,
    );
    const badDepthRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/a/b/c/d.leaf"),
      libEnv,
    );
    const badExtRes = await workerDefault.fetch(
      new Request("https://interleaf.bible/library/helloao/geneva/ROM.json"),
      libEnv,
    );
    assert(
      badPathRes.status === 404 && badDepthRes.status === 404 && badExtRes.status === 404,
      `R2 library must reject path traversal, deep keys, and non-.leaf extensions (got ${badPathRes.status}/${badDepthRes.status}/${badExtRes.status})`,
    );
  }

  // Cross-chapter verse range expansion, splitting, and tag normalization via Rust WASM
  {
    const baseSrc = 'title "Range Test"\nv11n eng\nby human:dylan\ndate 2026-12-19\n';
    const marked = applyLeafMutations(
      baseSrc,
      [{ op: "mark.set", refs: ["ISA.52.13-53.2"], style: "gold", tags: ["  #Servant Song! ", "2026"] }],
      { actor: "human:dylan", todayIso: "2026-12-19" },
    );
    assert(
      marked.source.includes("#servant-song") && marked.source.includes("#t-2026"),
      `applyLeafMutations must normalize tags via Rust WASM (got ${marked.source})`,
    );
    const snap = projectUserSnapshot({
      userId: "u_range",
      libraryName: "Range Test",
      actor: "human:dylan",
      rev: 1,
      leafSource: marked.source,
      sidecarEvents: [],
    });
    assert(
      snap.highlights.length === 5 &&
        snap.highlights.some((h) => h.ref === "ISA.52.15") &&
        snap.highlights.some((h) => h.ref === "ISA.53.2"),
      `projectUserSnapshot must expand cross-chapter mark ranges via Rust WASM (got ${snap.highlights.map((h) => h.ref).join(",")})`,
    );
    const split = applyLeafMutations(
      marked.source,
      [{ op: "mark.remove", refs: ["ISA.52.15"] }],
      { actor: "human:dylan", todayIso: "2026-12-19" },
    );
    const snapAfter = projectUserSnapshot({
      userId: "u_range",
      libraryName: "Range Test",
      actor: "human:dylan",
      rev: 2,
      leafSource: split.source,
      sidecarEvents: [],
    });
    assert(
      snapAfter.highlights.length === 4 && !snapAfter.highlights.some((h) => h.ref === "ISA.52.15"),
      `mark.remove must split cross-chapter ranges via Rust WASM (got ${snapAfter.highlights.map((h) => h.ref).join(",")})`,
    );
  }

  // First-party Interleaf Capture OAuth client + mediated `via tool:capture` proposed provenance preservation
  {
    const captureClient = validateOAuthClient(
      "https://capture.interleaf.bible",
      "https://capture.interleaf.bible/auth/callback",
    );
    assert(
      captureClient !== null &&
        captureClient.name === "Interleaf Capture" &&
        captureClient.icon === "https://interleaf.bible/favicon.svg",
      `Expected first-party Interleaf Capture OAuth client metadata, got ${JSON.stringify(captureClient)}`,
    );

    const mediatedSrc = [
      'title "Study"',
      "v11n eng",
      "by human:dylan",
      "date 2026-12-19",
      "",
      "@1SA.14.6",
      "  note: [via tool:capture, date 2026-12-19]",
      "    Nothing can hinder the Lord from saving by many or by few.",
      "",
    ].join("\n");
    const edited = applyLeafMutations(
      mediatedSrc,
      [
        { op: "mark.set", refs: ["JHN.3.16"], style: "gold", tags: ["study/john:3"] },
        { op: "note.set", ref: "1SA.14.6", lines: [{ text: "Verified personal note", depth: 0, bullet: false }] },
      ],
      { actor: "human:dylan", todayIso: "2026-12-19" },
    );
    assert(
      edited.source.includes("via tool:capture") &&
        edited.source.includes("Nothing can hinder the Lord") &&
        edited.source.includes("Verified personal note") &&
        edited.source.includes("#study-john-3"),
      `applyLeafMutations must preserve mediated via tool:capture proposed notes and normalize tags (got:\n${edited.source})`,
    );

    // Proofs / snapshot regression: whole-verse highlight must NOT be clobbered by phrase mark,
    // and unverified proposed (ai:* / via tool:capture / unverified source:*) marks must NOT leak into snapshot.highlights
    const proofsLeaf = [
      'title "Proofs Regression"',
      "v11n eng",
      "by human:dylan",
      "date 2026-12-19",
      "",
      "@ROM.8.1",
      "  mark gold",
      '  mark blue "no condemnation"',
      "",
      "@ROM.8.2",
      "  mark pink [by ai:gemini-4-neon]",
      "",
      "@ROM.8.3",
      "  mark green [by source:calvin]",
      "",
      "@ROM.8.4",
      "  mark purple [via tool:capture]",
      "",
      "@ROM.8.5",
      "  mark orange [by ai:gemini-4-neon, verified human:dylan 2026-12-19]",
      "",
    ].join("\n");
    const proofsSnap = projectUserSnapshot({
      userId: "u_proofs",
      libraryName: "Proofs Regression",
      actor: "human:dylan",
      rev: 1,
      leafSource: proofsLeaf,
      sidecarEvents: [],
    });
    const rom81 = proofsSnap.highlights.find((h) => h.ref === "ROM.8.1");
    assert(
      rom81?.color === "yellow" && rom81?.quote === null,
      `Whole-verse highlight on ROM.8.1 must not be overwritten by phrase mark (got ${JSON.stringify(rom81)})`,
    );
    assert(
      !proofsSnap.highlights.some((h) => h.ref === "ROM.8.2" || h.ref === "ROM.8.3" || h.ref === "ROM.8.4"),
      `Unverified ai:*, source:*, and via tool:capture marks must not leak into snapshot.highlights (got ${proofsSnap.highlights.map((h) => h.ref).join(",")})`,
    );
    assert(
      proofsSnap.highlights.some((h) => h.ref === "ROM.8.5" && h.color === "orange"),
      "Human-verified AI mark on ROM.8.5 must project into snapshot.highlights",
    );
  }

  // Live Spaces: zero-hop `lf1.<userId>.<secret>` capability links, privacy slicing, ETag/304, HTML vs .leaf negotiation, and revoke
  {
    const liveNs = createUserLeafNamespace();
    const liveDb = createBunD1();
    const liveUserId = "u_0123456789abcdefghij01";
    const liveTokSecret = "0123456789abcdef0123456789abcdef0123456789a";
    const liveBearer = `sv2.${liveUserId}.${liveTokSecret}`;
    const secretDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(liveTokSecret));
    const liveSecretHash = Array.from(new Uint8Array(secretDigest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const liveStub = liveNs.ns.get(liveNs.ns.idFromName(liveUserId));
    const seedRes = await liveStub.fetch(
      new Request("https://example.test/_internal/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          userId: liveUserId,
          secretHash: liveSecretHash,
          scopes: ["*"],
          clientId: "interleaf",
          ttlSec: 3600,
          name: "Pastor Mark",
        }),
      }),
    );
    assert(seedRes.status === 200, `seed-token failed: ${seedRes.status}`);

    const liveWorkerEnv = {
      ASSETS: {
        async fetch(req: Request | string) {
          const u = new URL(typeof req === "string" ? req : req.url);
          if (u.pathname === "/") {
            return new Response("<!doctype html><div id=\"app\"></div>", {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      },
      DB: liveDb,
      USER_LEAFS: liveNs.ns,
    };

    const studyV1 = [
      'title "Pastor Mark Personal"',
      "v11n eng",
      'by human:"Pastor Mark"',
      "date 2026-12-21",
      "",
      "@ROM.8.28",
      "  mark gold #romans-2027",
      "  note: #romans-2027",
      "    Week 1: All things work together for good.",
      "  note: #prayer",
      "    Private prayer note on the exact same verse that must never leak.",
      "",
      "@JHN.3.16",
      "  note: #private",
      "    Private journal entry in another book.",
      "",
      ":::",
      "Unfinished draft thoughts that must never leak.",
      ":::",
      "",
    ].join("\n");

    const syncRes = await workerDefault.fetch(
      new Request("https://example.test/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${liveBearer}`, "content-type": "application/json" },
        body: JSON.stringify({ opId: "op-live-1", source: studyV1, baseSource: null }),
      }),
      liveWorkerEnv as never,
    );
    assert(syncRes.status === 200, `sync studyV1 failed: ${syncRes.status}`);

    // Corpus-backed query is rejected cleanly at create time
    const badCorpusRes = await workerDefault.fetch(
      new Request("https://example.test/api/me/live-shares", {
        method: "POST",
        headers: { authorization: `Bearer ${liveBearer}`, "content-type": "application/json" },
        body: JSON.stringify({ scopeKind: "query", scopeRef: "G4151", title: "Greek" }),
      }),
      liveWorkerEnv as never,
    );
    assert(badCorpusRes.status === 400, `corpus query should return 400, got ${badCorpusRes.status}`);

    // Create a tag-scoped Live Space
    const createRes = await workerDefault.fetch(
      new Request("https://example.test/api/me/live-shares", {
        method: "POST",
        headers: { authorization: `Bearer ${liveBearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          scopeKind: "query",
          scopeRef: "#romans-2027",
          title: "Romans — Spring 2027",
        }),
      }),
      liveWorkerEnv as never,
    );
    assert(createRes.status === 201, `create live share failed: ${createRes.status}`);
    const created = (await createRes.json()) as {
      share: { id: string; token: string; title: string; scopeKind: string; scopeRef: string };
      stats: { artifactCount: number };
    };
    assert(created.share.token.startsWith(`lf1.${liveUserId}.`), `unexpected token: ${created.share.token}`);
    assert(created.stats.artifactCount === 2, `expected 2 matching artifacts, got ${created.stats.artifactCount}`);

    // List live shares
    const listRes = await workerDefault.fetch(
      new Request("https://example.test/api/me/live-shares", {
        headers: { authorization: `Bearer ${liveBearer}` },
      }),
      liveWorkerEnv as never,
    );
    const listed = (await listRes.json()) as { shares: Array<{ id: string; token: string }> };
    assert(listed.shares.length === 1 && listed.shares[0].id === created.share.id, "list live shares mismatch");

    // Fetch public `.leaf` feed (unauthenticated, zero cookies)
    const feedUrl = `https://example.test/live/${created.share.token}.leaf`;
    const feedRes1 = await workerDefault.fetch(new Request(feedUrl), liveWorkerEnv as never);
    assert(feedRes1.status === 200, `public live feed failed: ${feedRes1.status}`);
    assert(feedRes1.headers.get("access-control-allow-origin") === "*", "live feed missing CORS *");
    assert(feedRes1.headers.get("x-robots-tag") === "noindex, nofollow", "live feed missing noindex");
    const etag1 = feedRes1.headers.get("etag") ?? "";
    assert(etag1.startsWith('"lf-'), `unexpected live ETag: ${etag1}`);
    const feedBody1 = await feedRes1.text();
    assert(feedBody1.includes('title "Romans — Spring 2027"'), "live feed missing custom title");
    assert(feedBody1.includes("Week 1: All things work together"), "live feed missing shared note");
    assert(!feedBody1.includes("Private prayer note"), "CRITICAL: private #prayer note on same verse leaked!");
    assert(!feedBody1.includes("Private journal entry"), "CRITICAL: other book note leaked!");
    assert(!feedBody1.includes("Unfinished draft thoughts"), "CRITICAL: ::: draft leaked!");

    // Conditional GET returns 304 Not Modified
    const feed304 = await workerDefault.fetch(
      new Request(feedUrl, { headers: { "if-none-match": etag1 } }),
      liveWorkerEnv as never,
    );
    assert(feed304.status === 304, `expected 304 on matching ETag, got ${feed304.status}`);

    // Browser navigation to `/live/<token>` with Accept: text/html serves Reader SPA shell with noindex
    const htmlRes = await workerDefault.fetch(
      new Request(`https://example.test/live/${created.share.token}`, {
        headers: { accept: "text/html,application/xhtml+xml" },
      }),
      liveWorkerEnv as never,
    );
    assert(htmlRes.status === 200, `HTML live route failed: ${htmlRes.status}`);
    assert((htmlRes.headers.get("content-type") ?? "").includes("text/html"), "expected text/html for browser navigation");
    assert(htmlRes.headers.get("x-robots-tag") === "noindex, nofollow", "HTML live route missing noindex");

    // Unrelated private edit MUST NOT change live ETag
    const studyV2PrivateOnly = studyV1 + "\n@PSA.23.1\n  note: #prayer\n    Another private prayer.\n";
    await workerDefault.fetch(
      new Request("https://example.test/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${liveBearer}`, "content-type": "application/json" },
        body: JSON.stringify({ opId: "op-live-2", source: studyV2PrivateOnly, baseSource: studyV1 }),
      }),
      liveWorkerEnv as never,
    );
    const feedStill304 = await workerDefault.fetch(
      new Request(feedUrl, { headers: { "if-none-match": etag1 } }),
      liveWorkerEnv as never,
    );
    assert(feedStill304.status === 304, `private-only edit must preserve live ETag (got ${feedStill304.status})`);

    // Matching edit updates live `.leaf` and rotates ETag
    const studyV3Shared = studyV2PrivateOnly + "\n@ROM.9.1\n  note: #romans-2027\n    Week 2: Paul's anguish for Israel.\n";
    await workerDefault.fetch(
      new Request("https://example.test/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${liveBearer}`, "content-type": "application/json" },
        body: JSON.stringify({ opId: "op-live-3", source: studyV3Shared, baseSource: studyV2PrivateOnly }),
      }),
      liveWorkerEnv as never,
    );
    const feedRes2 = await workerDefault.fetch(
      new Request(feedUrl, { headers: { "if-none-match": etag1 } }),
      liveWorkerEnv as never,
    );
    assert(feedRes2.status === 200, `expected 200 after matching edit, got ${feedRes2.status}`);
    const etag2 = feedRes2.headers.get("etag") ?? "";
    assert(etag2 !== etag1, "ETag must rotate after matching live update");
    const feedBody2 = await feedRes2.text();
    assert(feedBody2.includes("Week 2: Paul's anguish"), "live feed missing Week 2 update");
    assert(!feedBody2.includes("Another private prayer"), "new private prayer leaked!");

    // Revoke immediately returns 404
    const revokeRes = await workerDefault.fetch(
      new Request(`https://example.test/api/me/live-shares/${created.share.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${liveBearer}` },
      }),
      liveWorkerEnv as never,
    );
    assert(revokeRes.status === 200, `revoke failed: ${revokeRes.status}`);
    const feedAfterRevoke = await workerDefault.fetch(new Request(feedUrl), liveWorkerEnv as never);
    assert(feedAfterRevoke.status === 404, `revoked live share must return 404, got ${feedAfterRevoke.status}`);

    // 12. Capability-token Email-to-.leaf ingest lifecycle & strict leaf:propose enforcement
    // Cross-origin Bearer requests from https://interleaf.bible -> https://account.route.bible
    // MUST include Access-Control-Allow-Origin: * (and never Access-Control-Allow-Credentials)
    // across OPTIONS, unauthenticated 401, and 200/201 JSON responses wrapped by worker/index.ts.
    const emailPreflight = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/email-ingest", {
        method: "OPTIONS",
        headers: {
          origin: "https://interleaf.bible",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization, content-type",
        },
      }),
      liveWorkerEnv as never,
    );
    assert(emailPreflight.status === 204, `email-ingest OPTIONS failed: ${emailPreflight.status}`);
    assert(
      emailPreflight.headers.get("access-control-allow-origin") === "*",
      "cross-origin OPTIONS from interleaf.bible must return Access-Control-Allow-Origin: *",
    );
    assert(
      emailPreflight.headers.get("access-control-allow-credentials") === null,
      "non-first-party origin must not receive Access-Control-Allow-Credentials",
    );

    const emailUnauthCors = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/email-ingest", {
        headers: { origin: "https://interleaf.bible" },
      }),
      liveWorkerEnv as never,
    );
    assert(emailUnauthCors.status === 401, `expected 401 on unauthenticated email-ingest, got ${emailUnauthCors.status}`);
    assert(
      emailUnauthCors.headers.get("access-control-allow-origin") === "*",
      "401 response on /api/me/email-ingest must include Access-Control-Allow-Origin: * for Bearer clients",
    );
    assert(
      emailUnauthCors.headers.get("access-control-allow-credentials") === null,
      "401 response for non-first-party origin must not include Access-Control-Allow-Credentials",
    );

    const configCrossOrigin = await workerDefault.fetch(
      new Request("https://account.route.bible/config.json", {
        headers: { origin: "https://interleaf.bible" },
      }),
      liveWorkerEnv as never,
    );
    assert(configCrossOrigin.status === 200, `config.json GET failed: ${configCrossOrigin.status}`);
    assert(
      configCrossOrigin.headers.get("access-control-allow-origin") === "*",
      "config.json cross-origin response must include Access-Control-Allow-Origin: *",
    );

    const configFirstParty = await workerDefault.fetch(
      new Request("https://account.route.bible/config.json", {
        headers: { origin: "https://route.bible" },
      }),
      liveWorkerEnv as never,
    );
    assert(
      configFirstParty.headers.get("access-control-allow-origin") === "https://route.bible" &&
        configFirstParty.headers.get("access-control-allow-credentials") === "true",
      "first-party route.bible origin must still receive credentialed CORS headers",
    );

    const emailInitGet = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/email-ingest", {
        headers: {
          origin: "https://interleaf.bible",
          authorization: `Bearer ${liveBearer}`,
        },
      }),
      liveWorkerEnv as never,
    );
    assert(emailInitGet.status === 200, `email-ingest GET failed: ${emailInitGet.status}`);
    assert(
      emailInitGet.headers.get("access-control-allow-origin") === "*",
      "email-ingest GET from interleaf.bible must include Access-Control-Allow-Origin: *",
    );
    assert(
      emailInitGet.headers.get("access-control-allow-credentials") === null,
      "email-ingest GET from interleaf.bible must not include Access-Control-Allow-Credentials",
    );
    const emailInitJson = (await emailInitGet.json()) as { enabled: boolean; token: string | null };
    assert(emailInitJson.enabled === false && emailInitJson.token === null, "email-ingest must default disabled");

    const emailEnableRes = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/email-ingest", {
        method: "POST",
        headers: {
          origin: "https://interleaf.bible",
          authorization: `Bearer ${liveBearer}`,
        },
      }),
      liveWorkerEnv as never,
    );
    assert(emailEnableRes.status === 201, `email-ingest enable failed: ${emailEnableRes.status}`);
    assert(
      emailEnableRes.headers.get("access-control-allow-origin") === "*",
      "email-ingest POST from interleaf.bible must include Access-Control-Allow-Origin: *",
    );
    const emailEnabled = (await emailEnableRes.json()) as { enabled: boolean; token: string };
    assert(emailEnabled.enabled === true && emailEnabled.token.startsWith("in1."), "expected in1.* base32 capability token");
    assert(emailEnabled.token.length === 56, `expected 56-char RFC 5321 token, got ${emailEnabled.token.length}`);

    // Case-insensitive resolve succeeds
    const resolveRes = await workerDefault.fetch(
      new Request("https://example.test/v1/ingest/email/resolve", {
        headers: { "x-interleaf-ingest-token": emailEnabled.token.toUpperCase() },
      }),
      liveWorkerEnv as never,
    );
    assert(resolveRes.status === 200, `email resolve failed: ${resolveRes.status}`);
    const resolvedJson = (await resolveRes.json()) as { ok: boolean; actor: string };
    assert(resolvedJson.ok === true && resolvedJson.actor.startsWith("human:"), "resolve must return human actor");

    // Strict leaf:propose enforcement: unmediated / forged verified fragments MUST be rejected (403)
    const forgedEmailPush = await workerDefault.fetch(
      new Request("https://example.test/v1/ingest/email/push", {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": emailEnabled.token,
          "content-type": "text/plain",
        },
        body: `@ROM.8.28\n  note: [by ${resolvedJson.actor}, verified ${resolvedJson.actor} 2026-12-21]\n    Forged verified email note.\n`,
      }),
      liveWorkerEnv as never,
    );
    assert(forgedEmailPush.status === 403, `forged verified email push must be blocked with 403, got ${forgedEmailPush.status}`);

    // Valid mediated proposal merges additively and deduplicates by Idempotency-Key
    const validEmailPush = await workerDefault.fetch(
      new Request("https://example.test/v1/ingest/email/push", {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": emailEnabled.token,
          "content-type": "text/plain",
          "idempotency-key": "email:test-msg-001",
          "x-interleaf-email-subject": encodeURIComponent("Romans 8"),
        },
        body: `@ROM.8.28\n  note: #email [by ${resolvedJson.actor}, via tool:email, date 2026-12-21]\n    God works all things for good.\n`,
      }),
      liveWorkerEnv as never,
    );
    assert(validEmailPush.status === 200, `valid email push failed: ${validEmailPush.status}`);
    const validPushJson = (await validEmailPush.json()) as { ok: boolean; changed: boolean; duplicate: boolean };
    assert(validPushJson.ok === true && validPushJson.changed === true && validPushJson.duplicate === false, "expected changed=true on first push");

    const dupEmailPush = await workerDefault.fetch(
      new Request("https://example.test/v1/ingest/email/push", {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": emailEnabled.token,
          "content-type": "text/plain",
          "idempotency-key": "email:test-msg-001",
        },
        body: `@ROM.8.28\n  note: #email [by ${resolvedJson.actor}, via tool:email, date 2026-12-21]\n    God works all things for good.\n`,
      }),
      liveWorkerEnv as never,
    );
    const dupPushJson = (await dupEmailPush.json()) as { ok: boolean; changed: boolean; duplicate: boolean };
    assert(dupPushJson.ok === true && dupPushJson.changed === false && dupPushJson.duplicate === true, "duplicate Message-ID must be idempotent");

    // Disable immediately revokes capability token
    const emailDisableRes = await workerDefault.fetch(
      new Request("https://account.route.bible/api/me/email-ingest", {
        method: "DELETE",
        headers: {
          origin: "https://interleaf.bible",
          authorization: `Bearer ${liveBearer}`,
        },
      }),
      liveWorkerEnv as never,
    );
    assert(emailDisableRes.status === 200, `email-ingest disable failed: ${emailDisableRes.status}`);
    assert(
      emailDisableRes.headers.get("access-control-allow-origin") === "*",
      "email-ingest DELETE from interleaf.bible must include Access-Control-Allow-Origin: *",
    );
    const resolveAfterDisable = await workerDefault.fetch(
      new Request("https://example.test/v1/ingest/email/resolve", {
        headers: { "x-interleaf-ingest-token": emailEnabled.token },
      }),
      liveWorkerEnv as never,
    );
    assert(resolveAfterDisable.status === 401, `disabled email token must return 401, got ${resolveAfterDisable.status}`);
  }

  // 20. Unified 10-min single-use Connect Handoff (browser #fragment sign-in + SSH key binding & revocation)
  {
    const db = createBunD1();
    const { ns } = createUserLeafNamespace();
    const now = 1_766_500_000_000;
    const sshEnv: AuthEnv = {
      DB: db,
      USER_LEAFS: ns,
      SSH_HOST: "leaf.example.test",
      SSH_GATEWAY_SECRET: "gw_secret_test_value_123456",
      now: () => now,
      sendEmail: async () => {},
    };
    const workerEnv = {
      ...sshEnv,
      ASSETS: {
        fetch: async () => new Response("<!doctype html><html><body>Reader</body></html>", { status: 200, headers: { "content-type": "text/html" } }),
      },
    };

    // Create an owner user via email OTP
    let otp = "";
    sshEnv.sendEmail = async (m) => {
      otp = m.code;
    };
    const sendRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/email/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "handoff@example.test" }),
      }),
      sshEnv,
    );
    assert(sendRes?.status === 200 && otp.length === 6, "handoff test OTP send failed");
    const verRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/email/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "handoff@example.test", code: otp }),
      }),
      sshEnv,
    );
    const { token: ownerToken } = (await verRes!.json()) as { token: string };

    // Mint a 10-min connect handoff link + SSH command
    const mintRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff", {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, origin: "https://example.test" },
      }),
      sshEnv,
    );
    assert(mintRes?.status === 200, `handoff create failed: ${mintRes?.status}`);
    const minted = (await mintRes!.json()) as {
      code: string;
      signInUrl: string;
      terminalCommand: string;
      sshHost: string;
      sshCommand: string;
    };
    assert(minted.code.startsWith("h1_"), "handoff code prefix");
    assert(minted.signInUrl === `https://example.test/auth/handoff#${minted.code}`, "signInUrl must place code in #fragment");
    assert(
      minted.terminalCommand === `sh -c "$(curl -fsSL https://example.test/sh)" -- ${minted.code}`,
      `terminalCommand must point to /sh bootstrapper, got: ${minted.terminalCommand}`,
    );
    assert(minted.sshCommand === `ssh ${minted.code}@leaf.example.test`, "sshCommand matches configured SSH_HOST");

    // GET /sh serves a valid POSIX shell bootstrapper dynamically bound to url.origin
    const shRes = await workerDefault.fetch(new Request("https://example.test/sh"), workerEnv as never);
    assert(shRes.status === 200 && (shRes.headers.get("content-type") ?? "").includes("text/x-shellscript"), "GET /sh serves shellscript");
    const shBody = await shRes.text();
    assert(
      shBody.includes('ORIGIN="${INTERLEAF_ORIGIN:-https://example.test}"') &&
        shBody.includes('MIN_VER="') &&
        shBody.includes("connect \"$@\""),
      "/sh embeds origin, MIN_VER self-upgrade gate, and invokes connect",
    );
    const shSyntax = Bun.spawnSync(["sh", "-n"], { stdin: new TextEncoder().encode(shBody) });
    assert(shSyntax.exitCode === 0, `/sh must pass sh -n syntax check: ${shSyntax.stderr.toString()}`);

    // GET /auth/handoff serves SPA HTML with Cache-Control: no-store
    const spaRes = await workerDefault.fetch(
      new Request("https://example.test/auth/handoff"),
      workerEnv as never,
    );
    assert(spaRes.status === 200 && spaRes.headers.get("cache-control") === "no-store", "GET /auth/handoff serves no-store SPA");

    // Browser redemption succeeds once, issues reader grant + refresh token, and blocks replay!
    const redeemRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: minted.code }),
      }),
      sshEnv,
    );
    assert(redeemRes?.status === 200, `browser redeem failed: ${redeemRes?.status}`);
    const redeemed = (await redeemRes!.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
      user: { id: string; name: string };
    };
    assert(redeemed.access_token.startsWith("sv2.") && redeemed.refresh_token.startsWith("svr2."), "redeem returns sv2 + svr2");
    assert(redeemed.scope === "read leaf:write", "redeem returns reader scope");
    const replayRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: minted.code }),
      }),
      sshEnv,
    );
    assert(replayRes?.status === 401, "replayed handoff code MUST be rejected");

    // Scope non-escalation: first-party `interleaf` reader grant can mint a handoff,
    // and redeeming it MUST NOT set an owner `*` cookie!
    const readerMintRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff", {
        method: "POST",
        headers: { authorization: `Bearer ${redeemed.access_token}`, origin: "https://example.test" },
      }),
      sshEnv,
    );
    assert(readerMintRes?.status === 200, "first-party interleaf grant can mint handoff");
    const readerMinted = (await readerMintRes!.json()) as { code: string };
    const readerRedeemRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: readerMinted.code }),
      }),
      sshEnv,
    );
    assert(readerRedeemRes?.status === 200, "reader handoff redeem ok");
    assert(!readerRedeemRes!.headers.get("set-cookie"), "reader-minted handoff MUST NOT escalate to owner cookie");

    // SSH handoff redemption: rejects missing/wrong gateway secret, binds pubkey fingerprint when authorized
    const sshMintRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff", {
        method: "POST",
        headers: { authorization: `Bearer ${redeemed.access_token}` },
      }),
      sshEnv,
    );
    const { code: sshCode } = (await sshMintRes!.json()) as { code: string };
    const badGw = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff/redeem-ssh", {
        method: "POST",
        headers: { "content-type": "application/json", "x-interleaf-ssh-secret": "wrong" },
        body: JSON.stringify({ code: sshCode }),
      }),
      sshEnv,
    );
    assert(badGw?.status === 401, "wrong gateway secret must be rejected");

    const testFp = "SHA256:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdef0";
    const sshRedeem = await handleAuthAndOAuth(
      new Request("https://example.test/auth/handoff/redeem-ssh", {
        method: "POST",
        headers: { "content-type": "application/json", "x-interleaf-ssh-secret": sshEnv.SSH_GATEWAY_SECRET! },
        body: JSON.stringify({ code: sshCode, pubkey_fp: testFp, label: "MacBook Pro" }),
      }),
      sshEnv,
    );
    assert(sshRedeem?.status === 200, `ssh redeem failed: ${sshRedeem?.status}`);
    const sshRedeemJson = (await sshRedeem!.json()) as { token: string; bound_key: boolean };
    assert(sshRedeemJson.bound_key === true && sshRedeemJson.token.startsWith("sv2."), "ssh redeem binds key and returns token");

    // Returning visit lookup by pubkey fingerprint works & mints a live `/v1/leaf` token
    const sshLookup = await handleAuthAndOAuth(
      new Request("https://example.test/auth/ssh/lookup", {
        method: "POST",
        headers: { "content-type": "application/json", "x-interleaf-ssh-secret": sshEnv.SSH_GATEWAY_SECRET! },
        body: JSON.stringify({ pubkey_fp: testFp }),
      }),
      sshEnv,
    );
    assert(sshLookup?.status === 200, `ssh lookup failed: ${sshLookup?.status}`);
    const lookupJson = (await sshLookup!.json()) as { token: string };
    const leafGet = await workerDefault.fetch(
      new Request("https://example.test/v1/leaf", {
        headers: { authorization: `Bearer ${lookupJson.token}`, accept: "text/plain" },
      }),
      workerEnv as never,
    );
    assert(leafGet.status === 200, `ssh-minted token can read /v1/leaf: ${leafGet.status}`);

    // List & revoke SSH key -> immediately revokes D1 lookup AND active UserLeafDO session tokens!
    const keysListRes = await handleAuthAndOAuth(
      new Request("https://example.test/auth/ssh/keys", {
        headers: { authorization: `Bearer ${redeemed.access_token}` },
      }),
      sshEnv,
    );
    const keysList = (await keysListRes!.json()) as { keys: Array<{ fp: string; label: string }> };
    assert(keysList.keys.length === 1 && keysList.keys[0]!.fp === testFp, "ssh key listed");

    const revokeRes = await handleAuthAndOAuth(
      new Request(`https://example.test/auth/ssh/keys/${encodeURIComponent(testFp)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${redeemed.access_token}` },
      }),
      sshEnv,
    );
    assert(revokeRes?.status === 200, "ssh key revoke ok");

    const lookupAfter = await handleAuthAndOAuth(
      new Request("https://example.test/auth/ssh/lookup", {
        method: "POST",
        headers: { "content-type": "application/json", "x-interleaf-ssh-secret": sshEnv.SSH_GATEWAY_SECRET! },
        body: JSON.stringify({ pubkey_fp: testFp }),
      }),
      sshEnv,
    );
    assert(lookupAfter?.status === 404, "revoked ssh key lookup must return 404");

    const leafAfterRevoke = await workerDefault.fetch(
      new Request("https://example.test/v1/leaf", {
        headers: { authorization: `Bearer ${lookupJson.token}`, accept: "text/plain" },
      }),
      workerEnv as never,
    );
    assert(leafAfterRevoke.status === 401, "revoked ssh key must immediately invalidate active SSH tokens");
  }

  // 18. Data-safety hardening: live-sync shrink/validation parity, high-water-mark pre-shrink backup,
  //     full D1 migration replay, and frozen legacy UserLeafDO SQLite upgrade compatibility.
  {
    // 18a. Every SQL file in migrations/ must apply cleanly in order on fresh SQLite
    const migDb = new Database(":memory:");
    const migFiles = readdirSync(resolve(ROOT, "migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    assert(migFiles.length >= 7, `expected at least 7 D1 migrations, got ${migFiles.length}`);
    for (const file of migFiles) {
      migDb.exec(readFileSync(resolve(ROOT, "migrations", file), "utf8"));
    }
    const migTables = new Set(
      (migDb.query("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    for (const reqTable of ["users", "passkeys", "auth_challenges", "oauth_codes", "rate_limits", "ssh_keys"]) {
      assert(migTables.has(reqTable), `all-migrations replay missing table '${reqTable}'`);
    }

    // 18b. Live sync (`POST /api/me/sync` + WebSocket `sync`) must enforce empty, validation, and shrink guards
    //      and preserve high-water-mark pre-shrink snapshots across cascading shrinks.
    const guardSql = createBunSqlAdapter();
    const guardEngine = new UserLeafEngine({ sql: guardSql });
    const guardUser = newUserId();
    const guardTok = makeToken(guardUser);
    const guardToken = guardTok.raw;
    const guardHash = await sha256Hex(guardTok.secret);
    guardEngine.ensureSchema();
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    guardSql.exec(
      "INSERT INTO tokens (id, secret_hash, scopes, client_id, created_at, expires_at) VALUES (?1, ?2, ?3, NULL, ?4, ?5)",
      "tok_guard_owner",
      guardHash,
      "*",
      futureExp - 3600,
      futureExp,
    );

    const buildEntriesDoc = (count: number, tag = "#guard"): string => {
      const lines = ['title "Guard Study"', "by human:tester", ""];
      for (let i = 1; i <= count; i++) {
        lines.push(`@PSA.119.${i}`, `  mark gold ${tag}`);
      }
      return `${lines.join("\n")}\n`;
    };

    const seed60 = buildEntriesDoc(60);
    const seedRes = guardEngine.applyLeafSourceSync({
      userId: guardUser,
      opId: "guard-seed-60",
      source: seed60,
      baseSource: null,
    });
    assert(seedRes.ok && seedRes.entryCount === 60, `seed60 sync must succeed (got ${JSON.stringify(seedRes)})`);

    // Empty body rejected via HTTP /api/me/sync
    const emptySyncRes = await guardEngine.fetch(
      new Request("https://account.route.bible/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
        body: JSON.stringify({ opId: "guard-empty", source: "   \n  ", baseSource: seedRes.source }),
      }),
    );
    assert(emptySyncRes.status === 400, `empty POST /api/me/sync must fail with 400 (got ${emptySyncRes.status})`);
    const emptySyncJson = (await emptySyncRes.json()) as { ok: boolean; code?: string };
    assert(emptySyncJson.ok === false && emptySyncJson.code === "EMPTY_SOURCE", "empty sync must return EMPTY_SOURCE");

    // Syntax error rejected via HTTP /api/me/sync without clobbering stored archive
    const badSyntaxRes = await guardEngine.fetch(
      new Request("https://account.route.bible/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          opId: "guard-syntax-err",
          source: 'by human:tester\n@NOTABOOK.999.999\n  mark gold\n',
          baseSource: seedRes.source,
        }),
      }),
    );
    assert(badSyntaxRes.status === 422, `invalid .leaf on POST /api/me/sync must return 422 (got ${badSyntaxRes.status})`);
    const badSyntaxJson = (await badSyntaxRes.json()) as { ok: boolean; code?: string };
    assert(
      badSyntaxJson.ok === false && badSyntaxJson.code === "VALIDATION_ERROR",
      "invalid syntax sync must return VALIDATION_ERROR",
    );
    assert(guardEngine.getLeafSource(guardUser).includes("@PSA.119.60"), "invalid sync must leave archive untouched");

    // Catastrophic shrink blocked on POST /api/me/sync without allowShrink
    const shrink30 = buildEntriesDoc(30);
    const blockedSyncRes = await guardEngine.fetch(
      new Request("https://account.route.bible/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
        body: JSON.stringify({ opId: "guard-shrink-block", source: shrink30, baseSource: seedRes.source }),
      }),
    );
    assert(
      blockedSyncRes.status === 409,
      `catastrophic shrink on POST /api/me/sync must return 409 (got ${blockedSyncRes.status})`,
    );
    const blockedSyncJson = (await blockedSyncRes.json()) as { ok: boolean; code?: string; droppedCount?: number };
    assert(
      blockedSyncJson.ok === false && blockedSyncJson.code === "SHRINK_GUARD" && blockedSyncJson.droppedCount === 30,
      `blocked /api/me/sync must return SHRINK_GUARD (got ${JSON.stringify(blockedSyncJson)})`,
    );
    assert(guardEngine.getLeafSource(guardUser).includes("@PSA.119.60"), "blocked sync must leave 60 entries intact");

    // Catastrophic shrink ALSO blocked over WebSocket `sync` frame
    const wsSent: string[] = [];
    const fakeWs = {
      send(payload: string) {
        wsSent.push(payload);
      },
      deserializeAttachment() {
        return { userId: guardUser, clientId: "ws-guard-client", scopes: ["*"], mode: "full" };
      },
      close() {},
    };
    const guardDo = new UserLeafDO({ storage: { sql: guardSql } });
    await guardDo.webSocketMessage(
      fakeWs as unknown as WebSocket,
      JSON.stringify({ type: "sync", opId: "guard-ws-shrink", source: shrink30, baseSource: seedRes.source }),
    );
    assert(wsSent.length === 1, "WS shrink guard must send error frame");
    const wsErr = JSON.parse(wsSent[0]!) as { type: string; code?: string; opId?: string };
    assert(
      wsErr.type === "error" && wsErr.code === "SHRINK_GUARD" && wsErr.opId === "guard-ws-shrink",
      `WS shrink must return SHRINK_GUARD error (got ${wsSent[0]})`,
    );

    // Cascading explicit shrinks (60 -> 30 -> 5) must preserve the 60-entry high-water-mark backup
    const allow1 = await guardEngine.fetch(
      new Request("https://account.route.bible/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          opId: "guard-shrink-30",
          source: shrink30,
          baseSource: seedRes.source,
          allowShrink: true,
        }),
      }),
    );
    assert(allow1.status === 200, "explicit allowShrink=true (60->30) must succeed");
    const after30Source = guardEngine.getLeafSource(guardUser);
    const shrink5 = buildEntriesDoc(5);
    const allow2 = await guardEngine.fetch(
      new Request("https://account.route.bible/api/me/sync", {
        method: "POST",
        headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          opId: "guard-shrink-5",
          source: shrink5,
          baseSource: after30Source,
          allowShrink: true,
        }),
      }),
    );
    assert(allow2.status === 200, "explicit allowShrink=true (30->5) must succeed");
    const hwmBackup = guardEngine.getPreShrinkBackup();
    assert(
      hwmBackup !== null && hwmBackup.entryCount === 60 && hwmBackup.source.includes("@PSA.119.60"),
      `cascading shrink must keep 60-entry high-water-mark backup (got entryCount=${hwmBackup?.entryCount})`,
    );

    // 18c. Frozen legacy UserLeafDO SQLite upgrade fixture:
    //      Pre-populate raw SQLite rows mimicking an older deployed UserLeafDO (without newer optional
    //      meta keys) and prove current UserLeafEngine boots, authenticates, reads, merges, and mutates losslessly.
    const legacyRawDb = new Database(":memory:");
    legacyRawDb.exec(`
      CREATE TABLE leaf_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE tokens (
        id TEXT PRIMARY KEY,
        secret_hash TEXT UNIQUE NOT NULL,
        scopes TEXT NOT NULL,
        client_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        refresh_hash TEXT UNIQUE,
        refresh_expires_at INTEGER
      );
      CREATE TABLE leaf_revs (rev INTEGER PRIMARY KEY, source TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE leaf_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT UNIQUE NOT NULL,
        actor TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE sidecar_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        ts INTEGER NOT NULL,
        app TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        tags_json TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
      CREATE TABLE compat_v2_events (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        ts INTEGER NOT NULL,
        app TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        tags_json TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
      CREATE TABLE cold_backup_diffs (sha TEXT PRIMARY KEY, diff_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE live_shares (
        id TEXT PRIMARY KEY,
        secret_hash TEXT UNIQUE NOT NULL,
        token TEXT NOT NULL,
        title TEXT NOT NULL,
        scope_kind TEXT NOT NULL,
        scope_ref TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    const legacyUserId = newUserId();
    const legacyTok = makeToken(legacyUserId);
    const legacyBearer = legacyTok.raw;
    const legacyTokenHash = await sha256Hex(legacyTok.secret);
    const legacyShareTok = makeLiveShareToken(legacyUserId);
    const legacyShareHash = await sha256Hex(legacyShareTok.secret);
    const legacyLeaf = [
      'title "Legacy Archive"',
      "by human:Legacy",
      "",
      "@ROM.8.1",
      "  mark gold #grace [date 2026-11-12]",
      "  note: [date 2026-11-12]",
      "    No condemnation in Christ Jesus.",
      "  xref -> GAL.5.1 [date 2026-11-12]",
      "",
      "@GEN.1",
      "  read [date 2026-11-12]",
      "",
    ].join("\n");
    const legacyTs = 1794528000000;
    const legacyExp = Math.floor(Date.now() / 1000) + 86400;
    const insMeta = legacyRawDb.query("INSERT INTO leaf_meta (key, value) VALUES (?1, ?2)");
    insMeta.run("user_id", legacyUserId);
    insMeta.run("library_name", "Legacy Archive");
    insMeta.run("actor", "human:Legacy");
    insMeta.run("rev", "7");
    insMeta.run("leaf_rev", "4");
    insMeta.run("source", legacyLeaf);
    legacyRawDb
      .query("INSERT INTO leaf_revs (rev, source, created_at) VALUES (?1, ?2, ?3)")
      .run(4, legacyLeaf, legacyTs);
    legacyRawDb
      .query(
        "INSERT INTO tokens (id, secret_hash, scopes, client_id, created_at, expires_at) VALUES (?1, ?2, ?3, NULL, ?4, ?5)",
      )
      .run("tok_legacy_1", legacyTokenHash, "*", legacyExp - 86400, legacyExp);
    legacyRawDb
      .query(
        "INSERT INTO sidecar_events (id, ts, app, kind, ref, tags_json, data_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      )
      .run(
        "ev_legacy_srs_1",
        legacyTs,
        "proofs",
        "srs.reviewed",
        "ROM.8.1",
        "[]",
        JSON.stringify({ cardKey: "ROM.8.1#ref", rating: 3, rung: "S1" }),
      );
    legacyRawDb
      .query(
        "INSERT INTO live_shares (id, secret_hash, token, title, scope_kind, scope_ref, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      )
      .run(
        "ls_legacy_1",
        legacyShareHash,
        legacyShareTok.raw,
        "Romans 8 Live",
        "chapter",
        "ROM.8",
        legacyTs,
      );

    const legacySqlAdapter: SqlStorageLike = {
      exec(query: string, ...bindings: unknown[]) {
        const stmt = legacyRawDb.query(query);
        const trimmed = query.trim().toUpperCase();
        if (trimmed.startsWith("SELECT") || trimmed.includes("RETURNING")) {
          return { toArray: () => stmt.all(...(bindings as never[])) as Record<string, unknown>[] };
        }
        stmt.run(...(bindings as never[]));
        return { toArray: () => [] };
      },
    };
    const upgradedEngine = new UserLeafEngine({ sql: legacySqlAdapter });
    const legacyGet = await upgradedEngine.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        headers: { authorization: `Bearer ${legacyBearer}`, accept: "text/plain" },
      }),
    );
    assert(legacyGet.status === 200, `upgraded engine must serve legacy DO GET /v1/leaf (got ${legacyGet.status})`);
    const legacyEtag = legacyGet.headers.get("etag");
    assert(legacyEtag === '"4"', `legacy DO must preserve leaf_rev ETag "4" (got ${legacyEtag})`);
    const legacyBody = await legacyGet.text();
    assert(
      legacyBody.includes("@ROM.8.1") &&
        legacyBody.includes("No condemnation in Christ Jesus.") &&
        legacyBody.includes("xref -> GAL.5.1") &&
        legacyBody.includes("@GEN.1"),
      "upgraded engine must losslessly preserve legacy .leaf entries",
    );

    const legacySnapRes = await upgradedEngine.fetch(
      new Request("https://account.route.bible/api/me/snapshot", {
        headers: { authorization: `Bearer ${legacyBearer}` },
      }),
    );
    assert(legacySnapRes.status === 200, "legacy DO snapshot must succeed");
    const legacySnap = (await legacySnapRes.json()) as {
      rev: number;
      srs: { cards: Array<{ cardKey: string }> };
      highlights: Array<{ ref: string }>;
    };
    assert(
      legacySnap.rev === 7 &&
        legacySnap.srs.cards.some((c) => c.cardKey === "ROM.8.1#ref") &&
        legacySnap.highlights.some((h) => h.ref === "ROM.8.1"),
      "upgraded engine must preserve legacy rev, SRS sidecar, and projected highlights",
    );

    // Mutate upgraded legacy DO and verify monotonic rev + untouched live share + untouched legacy entries
    const legacyMutRes = await upgradedEngine.fetch(
      new Request("https://account.route.bible/api/me/mutate", {
        method: "POST",
        headers: { authorization: `Bearer ${legacyBearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          opId: "legacy-upgrade-mut-1",
          ops: [{ op: "mark.set", refs: ["JHN.3.16"], style: "blue", date: "2026-12-24" }],
        }),
      }),
    );
    assert(legacyMutRes.status === 200, "mutating upgraded legacy DO must succeed");
    assert(upgradedEngine.currentRev() === 8 && upgradedEngine.currentLeafRev() === 5, "revs must advance monotonically");
    assert(
      upgradedEngine.getLeafSource(legacyUserId).includes("No condemnation in Christ Jesus.") &&
        upgradedEngine.getLeafSource(legacyUserId).includes("@JHN.3.16"),
      "post-upgrade mutation must preserve legacy notes alongside new marks",
    );
    const legacySharesRes = await upgradedEngine.fetch(
      new Request("https://account.route.bible/api/me/live-shares", {
        headers: { authorization: `Bearer ${legacyBearer}` },
      }),
    );
    const legacySharesJson = (await legacySharesRes.json()) as { shares: Array<{ id: string }> };
    assert(
      legacySharesJson.shares.some((s) => s.id === "ls_legacy_1"),
      "post-upgrade DO must preserve legacy live_shares rows",
    );
  }

  // ---------------------------------------------------------------------------
  // Regression guard: unanchored 2-way union (`baseSource: null`) must NEVER
  // merge built-in demo presets (`romans8-mixed`) or overwrite an established
  // personal study's `title`, `by`, or `date` headers.
  // ---------------------------------------------------------------------------
  {
    await handleAuthAndOAuth(
      new Request("https://account.route.bible/auth/email/send", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://route.bible" },
        body: JSON.stringify({ email: "guard@example.com" }),
      }),
      authEnv,
    );
    const guardVerifyRes = await handleAuthAndOAuth(
      new Request("https://account.route.bible/auth/email/verify", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://route.bible" },
        body: JSON.stringify({ email: "guard@example.com", code: lastCode, name: "Personal" }),
      }),
      authEnv,
    );
    const guardAuth = (await guardVerifyRes!.json()) as { token: string; user: { id: string } };
    const guardUserId = guardAuth.user.id;
    const guardToken = guardAuth.token;
    const syncReq = async (opId: string, source: string, baseSource: string | null) => {
      const res = await workerDefault.fetch(
        new Request("https://account.route.bible/api/me/sync", {
          method: "POST",
          headers: { authorization: `Bearer ${guardToken}`, "content-type": "application/json" },
          body: JSON.stringify({ opId, source, baseSource }),
        }),
        workerEnv,
      );
      return (await res.json()) as { ok: boolean; strategy: string; rev: number };
    };
    const guardEngine = engines.get(guardUserId)!;

    const personalSeed = [
      'title "Personal"',
      "v11n eng",
      'by human:"dylan shade"',
      "date 2026-12-20",
      "",
      "@HAG.1.6",
      "  note: [date 2026-12-18]",
      "    It doesn't matter how hard you work, when you're working against the LORD",
      "",
    ].join("\n");
    const initRes = await syncReq("seed-personal", personalSeed, null);
    assert(initRes.ok, "initial personal study seed must succeed");
    const baseRev = guardEngine.currentLeafRev();

    // 1. Raw & reordered built-in demo presets with baseSource: null must be rejected as unchanged
    for (const demoVariant of [PRESETS[0]!.source, canonicalizeDocumentWasm(PRESETS[0]!.source)]) {
      const demoAttempt = await syncReq(`demo-push-${Math.random()}`, demoVariant, null);
      assert(
        demoAttempt.ok && demoAttempt.strategy === "unchanged" && guardEngine.currentLeafRev() === baseRev,
        "unanchored built-in showcase preset push must never mutate an account study",
      );
    }
    const afterDemo = guardEngine.getLeafSource(guardUserId);
    assert(
      afterDemo.includes('title "Personal"') &&
        afterDemo.includes('by human:"dylan shade"') &&
        !afterDemo.includes("Romans 8 — Life in the Spirit") &&
        !afterDemo.includes("Seed of the Woman"),
      "personal study header and entries must remain 100% untouched after blocked demo sync",
    );

    // 2. Unanchored offline union from another scratch/foreign header must union new entries
    //    WITHOUT clobbering `title "Personal"` or `by human:"dylan shade"` or hoisting `[by ...]`.
    const offlineScratch = [
      'title "Temporary Tab"',
      "v11n eng",
      "by human:reader",
      "date 2026-12-26",
      "",
      "@JHN.3.16",
      "  mark gold",
      "",
    ].join("\n");
    const unionRes = await syncReq("offline-union-1", offlineScratch, null);
    assert(unionRes.ok && guardEngine.currentLeafRev() === baseRev + 1, "legitimate offline union must advance rev");
    const afterUnion = guardEngine.getLeafSource(guardUserId);
    assert(
      afterUnion.includes('title "Personal"') &&
        afterUnion.includes('by human:"dylan shade"') &&
        afterUnion.includes("date 2026-12-20") &&
        afterUnion.includes("@JHN.3.16\n  mark gold") &&
        !afterUnion.includes('[by human:"dylan shade"') &&
        !afterUnion.includes("human:reader") &&
        guardEngine.libraryMeta(guardUserId).name === "Personal",
      `unanchored union must preserve owner header & adopt owner actor cleanly, got:\n${afterUnion}`,
    );

    // 3. Anchored 3-way edit (`baseSource: afterUnion`) intentionally renaming title still succeeds
    const renamed = afterUnion.replace('title "Personal"', 'title "Lifelong Study"');
    const renameRes = await syncReq("anchored-rename-1", renamed, afterUnion);
    assert(
      renameRes.ok &&
        guardEngine.getLeafSource(guardUserId).includes('title "Lifelong Study"') &&
        guardEngine.libraryMeta(guardUserId).name === "Lifelong Study",
      "anchored 3-way header rename must still apply normally",
    );
  }

  console.log(`✓ Interleaf donated auth + UserLeafDO verification passed (${passed} assertions).`);
}

await run();
