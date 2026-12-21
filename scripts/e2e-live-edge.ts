#!/usr/bin/env bun
/**
 * Live End-to-End Verification Script (Real Cloudflare `workerd` OR Live Production Edge).
 *
 * Proves over REAL HTTP(S) + REAL RFC-6455 WebSockets (`ws://` / `wss://`) + REAL D1 +
 * REAL SQLite `UserLeafDO` (Hibernatable WebSockets + Rust WASM) that:
 *   1. `route.bible` and `Interleaf` authenticate into the EXACT SAME `UserLeafDO`.
 *   2. `route.bible/schedule` chapter-by-chapter check-offs log real `.leaf` `read` lines
 *      and push LIVE over WebSocket to `Interleaf`.
 *   3. `Interleaf` `.leaf` edits (highlights + nested outline notes) merge via Rust WASM
 *      in `UserLeafDO` and push LIVE over WebSocket to `route.bible`.
 *   4. `route.bible` highlights push LIVE over WebSocket to `Interleaf`.
 *   5. Canonical `.leaf` & Markdown exports round-trip cleanly.
 *   6. Ephemeral E2E test user & DO state are erased cleanly via `DELETE /api/me/account`.
 *
 * Usage:
 *   bun scripts/e2e-live-edge.ts --origin http://127.0.0.1:8799 --local
 *   bun scripts/e2e-live-edge.ts --origin https://account.route.bible --prod
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { b64uEncode, sha256B64u, sha256Hex } from "../worker/auth/clients";

const ROOT = resolve(import.meta.dirname, "..");
const CF_BIN = resolve(ROOT, "node_modules/.bin/cf");
const D1_ID = process.env.INTERLEAF_AUTH_D1_ID?.trim() ?? "";

function argValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : null;
}

const ORIGIN = (argValue("--origin") ?? "http://127.0.0.1:8799").replace(/\/+$/, "");
const IS_LOCAL = process.argv.includes("--local");
const IS_PROD = process.argv.includes("--prod");
const PERSIST_TO = argValue("--persist-to");

let passed = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  passed += 1;
}

function runD1Query(sql: string): void {
  if (!D1_ID) {
    throw new Error("Set INTERLEAF_AUTH_D1_ID in env or mise.local.toml before running e2e-live-edge.ts.");
  }
  const args = ["d1", "query", D1_ID, "--sql", sql];
  if (IS_LOCAL) args.push("--local");
  if (PERSIST_TO) args.push("--persist-to", PERSIST_TO);
  const res = spawnSync(CF_BIN, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    throw new Error(`cf d1 query failed (${res.status}): ${res.stderr || res.stdout}`);
  }
}

interface WsFrame {
  type?: string;
  rev?: number;
  opId?: string;
  originClientId?: string | null;
  error?: string;
  snapshot?: {
    rev: number;
    leafSource: string;
    library: { id: string; name: string };
    highlights: Array<{ ref: string; color: string; style: string }>;
    blocks: Array<{ ref: string | null; text: string }>;
    reads: Array<{ ref: string; date: string; plan: string | null }>;
  };
}

class LiveWsHelper {
  readonly ws: WebSocket;
  readonly frames: WsFrame[] = [];
  private waiters: Array<{
    pred: (f: WsFrame) => boolean;
    resolve: (f: WsFrame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(url: string, protocols: string[]) {
    this.ws = new WebSocket(url, protocols);
    this.ws.addEventListener("message", (ev) => {
      try {
        const frame = JSON.parse(String(ev.data)) as WsFrame;
        this.frames.push(frame);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i]!;
          if (w.pred(frame)) {
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(frame);
          }
        }
      } catch {
        // Ignore non-JSON frames
      }
    });
  }

  waitOpen(timeoutMs = 10_000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), timeoutMs);
      this.ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      this.ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("WebSocket error before open"));
        },
        { once: true },
      );
      this.ws.addEventListener(
        "close",
        (ev) => {
          clearTimeout(timer);
          reject(new Error(`WebSocket closed before open (${ev.code} ${ev.reason})`));
        },
        { once: true },
      );
    });
  }

  waitFor(pred: (f: WsFrame) => boolean, label: string, timeoutMs = 10_000): Promise<WsFrame> {
    const existing = this.frames.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS frame: ${label} (seen ${this.frames.length} frames)`));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  close(): void {
    try {
      this.ws.close(1000, "e2e-done");
    } catch {
      // Ignore
    }
  }
}

async function run(): Promise<void> {
  const modeLabel = IS_PROD ? "PROD" : IS_LOCAL ? "LOCAL WORKERD" : "REMOTE";
  console.log(`[e2e-live-edge] Mode=${modeLabel} Origin=${ORIGIN}`);

  // 1. Check /config.json and OAuth discovery
  const cfgRes = await fetch(`${ORIGIN}/config.json`);
  assert(cfgRes.status === 200, `GET /config.json returned ${cfgRes.status}`);
  const cfg = (await cfgRes.json()) as {
    interleafBackend?: boolean;
    accountsConfigured?: boolean;
    appleClientId?: string | null;
    emailConfigured?: boolean;
  };
  assert(cfg.interleafBackend === true, "/config.json exposes interleafBackend: true");
  assert(cfg.accountsConfigured === true, "/config.json exposes accountsConfigured: true");
  if (IS_PROD) {
    assert(cfg.appleClientId === "tools.selah.vault.web", "prod /config.json has APPLE_CLIENT_ID");
    assert(cfg.emailConfigured === true, "prod /config.json has emailConfigured: true");
  }

  const oauthMetaRes = await fetch(`${ORIGIN}/.well-known/oauth-authorization-server`);
  assert(oauthMetaRes.status === 200, `OAuth discovery returned ${oauthMetaRes.status}`);
  const oauthMeta = (await oauthMetaRes.json()) as { scopes_supported?: string[] };
  assert(oauthMeta.scopes_supported?.includes("leaf:write"), "OAuth discovery advertises leaf:write");

  // 2. Seed ephemeral 60s email_otp directly in D1 (no prod backdoor!)
  const nonce = b64uEncode(crypto.getRandomValues(new Uint8Array(6))).toLowerCase().replace(/[^a-z0-9]/g, "");
  const email = `e2e-${nonce}@route.bible`;
  const code = "482913";
  const otpId = `otp_e2e_${nonce}`;
  const secretHash = await sha256Hex(`${email}:${code}`);
  const nowMs = Date.now();
  const expiresAt = nowMs + 60_000;

  runD1Query(
    `INSERT INTO auth_challenges (id, kind, target, secret_hash, user_id, attempts, expires_at, created_at) VALUES ('${otpId}', 'email_otp', '${email}', '${secretHash}', NULL, 0, ${expiresAt}, ${nowMs});`,
  );

  let ownerToken = "";
  let wsRoute: LiveWsHelper | null = null;
  let wsInterleaf: LiveWsHelper | null = null;

  try {
    // 3. Sign in via donated auth -> route.bible owner session
    const verifyRes = await fetch(`${ORIGIN}/auth/email/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code, name: "E2E Verifier" }),
    });
    assert(verifyRes.status === 200, `POST /auth/email/verify returned ${verifyRes.status}`);
    const authData = (await verifyRes.json()) as {
      token: string;
      user: { id: string; name: string };
    };
    ownerToken = authData.token;
    const userId = authData.user.id;
    assert(/^u_[A-Za-z0-9_-]{22}$/.test(userId), `Valid userId provisioned: ${userId}`);
    assert(ownerToken.startsWith(`sv2.${userId}.`), "Owner token embeds exact userId");

    // 4. Complete full OAuth 2.1 + PKCE S256 grant for Interleaf client on SAME userId
    const verifier = `e2e_pkce_verifier_${b64uEncode(crypto.getRandomValues(new Uint8Array(32)))}`;
    const challenge = await sha256B64u(verifier);
    const redirectUri = "https://interleaf.bible/?rb_auth=1";
    const approveRes = await fetch(`${ORIGIN}/oauth/authorize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        client_id: "interleaf",
        redirect_uri: redirectUri,
        scope: "read leaf:write",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: `rb_e2e_${nonce}`,
        approve: true,
      }),
    });
    assert(approveRes.status === 200, `POST /oauth/authorize returned ${approveRes.status}`);
    const { redirect_to } = (await approveRes.json()) as { redirect_to: string };
    const authCode = new URL(redirect_to).searchParams.get("code");
    assert(Boolean(authCode), "OAuth authorize issued code");

    const tokenRes = await fetch(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: redirectUri,
        client_id: "interleaf",
        code_verifier: verifier,
      }),
    });
    assert(tokenRes.status === 200, `POST /oauth/token returned ${tokenRes.status}`);
    const grant = (await tokenRes.json()) as {
      access_token: string;
      user: { id: string };
    };
    assert(grant.user.id === userId, "Interleaf OAuth grant maps to the EXACT SAME userId");
    const interleafToken = grant.access_token;

    // 5. Open TWO live RFC-6455 WebSockets to the EXACT SAME UserLeafDO
    const wsBase = ORIGIN.replace(/^http/, "ws");
    wsRoute = new LiveWsHelper(`${wsBase}/api/me/ws?clientId=rb-e2e`, [
      "interleaf-v1",
      `token.${ownerToken}`,
    ]);
    wsInterleaf = new LiveWsHelper(`${wsBase}/api/me/ws?clientId=il-e2e`, [
      "interleaf-v1",
      `token.${interleafToken}`,
    ]);
    await Promise.all([wsRoute.waitOpen(), wsInterleaf.waitOpen()]);

    const snapRoute = await wsRoute.waitFor((f) => f.type === "snapshot", "route.bible initial snapshot");
    const snapInterleaf = await wsInterleaf.waitFor((f) => f.type === "snapshot", "Interleaf initial snapshot");
    assert(snapRoute.snapshot?.library.id === userId, "route.bible WS connected to user's UserLeafDO");
    assert(snapInterleaf.snapshot?.library.id === userId, "Interleaf WS connected to SAME UserLeafDO");

    // 6. route.bible/schedule checks off GEN.1 & GEN.2 -> live push to Interleaf!
    const t0 = performance.now();
    wsRoute.send({
      type: "mutate",
      opId: `sched-add-${nonce}`,
      ops: [
        {
          op: "read.set",
          refs: ["GEN.1", "GEN.2"],
          date: "2026-12-16",
          plan: "The Bible in a Year",
          done: true,
        },
      ],
    });
    const ilReadUpdate = await wsInterleaf.waitFor(
      (f) => f.type === "sync_update" && Boolean(f.snapshot?.leafSource.includes("@GEN.2")),
      "Interleaf live schedule read.set update",
    );
    const schedPushMs = Math.round(performance.now() - t0);
    assert(
      ilReadUpdate.snapshot!.leafSource.includes('read 2026-12-16 [plan "The Bible in a Year"]'),
      "Interleaf received canonical .leaf read touch live",
    );
    assert(ilReadUpdate.snapshot!.reads.length === 2, "Interleaf snapshot reports 2 chapters read");

    // Uncheck GEN.2 -> GEN.1 remains, GEN.2 removed live in Interleaf
    wsRoute.send({
      type: "mutate",
      opId: `sched-rm-${nonce}`,
      ops: [
        {
          op: "read.set",
          refs: ["GEN.2"],
          date: "2026-12-16",
          plan: "The Bible in a Year",
          done: false,
        },
      ],
    });
    const ilUncheckUpdate = await wsInterleaf.waitFor(
      (f) =>
        f.type === "sync_update" &&
        (f.rev ?? 0) > (ilReadUpdate.rev ?? 0) &&
        !f.snapshot?.leafSource.includes("@GEN.2"),
      "Interleaf live schedule uncheck update",
    );
    assert(ilUncheckUpdate.snapshot!.leafSource.includes("@GEN.1"), "GEN.1 preserved after unchecking GEN.2");

    // 7. Interleaf edits `.leaf` (highlight + nested outline note) -> WASM 3-way merge -> live push to route.bible!
    const baseSource = ilUncheckUpdate.snapshot!.leafSource;
    const editedSource = `${baseSource.trimEnd()}\n\n@ROM.8.28\n  mark gold\n  note:\n    All things work together for good.\n      - Especially in suffering\n`;
    const t1 = performance.now();
    wsInterleaf.send({
      type: "sync",
      opId: `il-edit-${nonce}`,
      source: editedSource,
      baseSource,
    });
    const rbNoteUpdate = await wsRoute.waitFor(
      (f) =>
        f.type === "sync_update" &&
        Boolean(f.snapshot?.highlights.some((h) => h.ref === "ROM.8.28")),
      "route.bible live Interleaf edit update",
    );
    const ilPushMs = Math.round(performance.now() - t1);
    assert(
      rbNoteUpdate.snapshot!.blocks.some((b) => b.text.includes("Especially in suffering")),
      "route.bible received nested outline note live from Interleaf",
    );
    assert(
      rbNoteUpdate.snapshot!.reads.some((r) => r.ref === "GEN.1" && r.plan === "The Bible in a Year"),
      "GEN.1 schedule read preserved across Interleaf WASM 3-way merge",
    );

    // 8. route.bible highlights JHN.3.16 -> live push to Interleaf!
    wsRoute.send({
      type: "mutate",
      opId: `rb-mark-${nonce}`,
      ops: [{ op: "mark.set", refs: ["JHN.3.16"], style: "blue", quote: "For God so loved the world" }],
    });
    const ilMarkUpdate = await wsInterleaf.waitFor(
      (f) => f.type === "sync_update" && Boolean(f.snapshot?.leafSource.includes("@JHN.3.16")),
      "Interleaf live highlight update from route.bible",
    );
    assert(ilMarkUpdate.snapshot!.leafSource.includes("mark blue"), "Interleaf received JHN.3.16 mark blue live");

    // 9. Canonical .leaf and Markdown export endpoints
    const leafRes = await fetch(`${ORIGIN}/api/me/leaf?canonical=1`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(leafRes.status === 200, `GET /api/me/leaf returned ${leafRes.status}`);
    const leafText = await leafRes.text();
    assert(leafText.includes("@GEN.1"), "Canonical .leaf contains GEN.1 read");
    assert(leafText.includes("@JHN.3.16"), "Canonical .leaf contains JHN.3.16 mark");
    assert(leafText.includes("@ROM.8.28"), "Canonical .leaf contains ROM.8.28 mark + note");

    const mdRes = await fetch(`${ORIGIN}/api/me/markdown`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(mdRes.status === 200, `GET /api/me/markdown returned ${mdRes.status}`);
    const mdText = await mdRes.text();
    assert(mdText.includes("Romans 8:28"), "Markdown export contains Romans 8:28");

    console.log(
      `[e2e-live-edge] Live WS push latency: schedule->Interleaf=${schedPushMs}ms, Interleaf->route.bible=${ilPushMs}ms`,
    );
  } finally {
    wsRoute?.close();
    wsInterleaf?.close();
    if (ownerToken) {
      const delRes = await fetch(`${ORIGIN}/api/me/account`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(delRes.status === 200, `Cleanup DELETE /api/me/account returned ${delRes.status}`);
      const postDelRes = await fetch(`${ORIGIN}/api/me/snapshot`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(postDelRes.status === 401, `Deleted token rejected with 401 (got ${postDelRes.status})`);
    } else {
      // Ensure orphaned challenge row is cleaned up if verify failed
      runD1Query(`DELETE FROM auth_challenges WHERE id = '${otpId}';`);
    }
  }

  console.log(`ALL LIVE EDGE E2E CHECKS PASSED (${passed} assertions).`);
}

await run();
