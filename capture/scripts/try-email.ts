#!/usr/bin/env bun
/**
 * Local frictionless sandbox for testing Interleaf's Email-to-.leaf prototype
 * (dev-only — never bundled into Capture or Vault Workers).
 *
 * Usage:
 *   mise run capture:email-try                         # Interactive browser sandbox on http://127.0.0.1:4190
 *   mise run capture:email-try -- --once               # Run 3 sample emails in terminal & print study.leaf
 *   mise run capture:email-try -- --eml ~/note.eml     # Ingest a real exported .eml file
 *   mise run capture:email-try -- --png ~/note.png --subject "Romans 8"
 *   mise run capture:email-try -- --subject "Romans 8 #sermon" --body "Romans 8:1 No condemnation."
 *
 * Optional live Cloudflare Workers AI (real Gemma 4 26B OCR/routing & Whisper):
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... mise run capture:email-try
 */

import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { makeToken, newUserId, sha256Hex } from "../../worker/auth/clients.js";
import type {
  DurableObjectNamespaceLike,
  DurableObjectStubLike,
  SqlStorageLike,
} from "../../worker/auth/types.js";
import workerDefault from "../../worker/index.js";
import { UserLeafEngine } from "../../worker/user-leaf.js";
import { setWorkerWasmInstanceForTest } from "../../worker/wasm.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import { decodeIlpackToSearchTsv } from "../src/core/offline-search.js";
import type { CaptureEnv } from "../worker/auth.js";
import type { InboundEmailMessageLike } from "../worker/email-ingest.js";
import { handleCaptureEmail, handleCaptureFetch } from "../worker/index.js";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const CAPTURE_ASSETS_DIR = path.resolve(
  REPO_ROOT,
  "capture/.cloudflare/output/v1/workers/default/assets",
);
const BSB_DATA_DIR = path.resolve(REPO_ROOT, "public/data/bsb");
const WASM_PATH = path.resolve(REPO_ROOT, "packages/interleaf/interleaf_wasm.wasm");

const wasmBytes = fs.readFileSync(WASM_PATH);
const engine = getSyncInterleaf(wasmBytes);
setWorkerWasmInstanceForTest(new WebAssembly.Module(wasmBytes));

// Hydrate local 31k-verse v6-Det + il-bert-q8-v1 packs so offline Email-to-.leaf sandbox
// exercises the exact same single-source Rust extractor + clutter filter as Reader & Capture!
let localMlReady = false;
{
  const ilpackPath = path.resolve(REPO_ROOT, "public/data/corpus-web.ilpack.br");
  const searchPackPath = path.resolve(REPO_ROOT, "src/data/search-pack.json.br");
  const extractPackPath = path.resolve(REPO_ROOT, "src/data/extract-pack.json.br");
  if (fs.existsSync(ilpackPath) && fs.existsSync(searchPackPath)) {
    const tsv = decodeIlpackToSearchTsv(new Uint8Array(zlib.brotliDecompressSync(fs.readFileSync(ilpackPath))));
    engine.loadCorpus(tsv);
    engine.loadSearchPack(new Uint8Array(zlib.brotliDecompressSync(fs.readFileSync(searchPackPath))));
    if (fs.existsSync(extractPackPath)) {
      const extRes = engine.loadExtractPack(new Uint8Array(zlib.brotliDecompressSync(fs.readFileSync(extractPackPath))));
      localMlReady = Boolean(extRes.ok);
    }
  }
}

function createSqlAdapter(): SqlStorageLike {
  const db = new Database(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.query(query);
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.includes("RETURNING")) {
        return { toArray: () => stmt.all(...(bindings as never[])) as Record<string, unknown>[] };
      }
      stmt.run(...(bindings as never[]));
      return { toArray: () => [] };
    },
  };
}

function createOptionalLiveCloudflareAi(): { ai: Ai | undefined; modeLabel: string } {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    return {
      ai: undefined,
      modeLabel: localMlReady
        ? "single-source Rust il-bert-q8-v1 + v6-Det (offline $0; set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for live Gemma Vision OCR)"
        : "deterministic offline fallback (set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for live Gemma 4 26B)",
    };
  }
  const ai = {
    async run(model: string, input: Record<string, unknown>): Promise<unknown> {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) {
        throw new Error(`Cloudflare AI ${res.status}: ${(await res.text()).slice(0, 160)}`);
      }
      return res.json();
    },
  } as unknown as Ai;
  return { ai, modeLabel: "LIVE Cloudflare Workers AI (Gemma 4 26B + Whisper)" };
}

async function createLocalSandbox() {
  const userId = newUserId();
  const engines = new Map<string, UserLeafEngine>();
  const ns: DurableObjectNamespaceLike = {
    idFromName: (name) => name,
    get(id): DurableObjectStubLike {
      const key = String(id);
      let eng = engines.get(key);
      if (!eng) {
        eng = new UserLeafEngine({ sql: createSqlAdapter() });
        engines.set(key, eng);
      }
      return { fetch: (req) => eng!.fetch(req) };
    },
  };

  const stub = ns.get(ns.idFromName(userId));
  const tok = makeToken(userId);
  const initRes = await stub.fetch(
    new Request("https://account.route.bible/_internal/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId,
        secretHash: await sha256Hex(tok.secret),
        scopes: ["*"],
        clientId: "interleaf",
        ttlSec: 86_400,
        name: "Dylan",
      }),
    }),
  );
  if (!initRes.ok) throw new Error(`Failed to initialize local vault: ${initRes.status}`);

  const mockDb = {
    prepare: () => ({
      bind: () => ({ first: async () => null, run: async () => ({ success: true }), all: async () => ({ results: [] }) }),
      first: async () => null,
      run: async () => ({ success: true }),
      all: async () => ({ results: [] }),
    }),
    batch: async () => [],
  };

  const vaultEnv = {
    ASSETS: {
      async fetch(input: Request | string): Promise<Response> {
        const u = new URL(typeof input === "string" ? input : input.url);
        const m = /^\/data\/bsb\/([1-4]?[A-Z]{2,3})\.json$/i.exec(u.pathname);
        if (m) {
          const p = path.join(BSB_DATA_DIR, `${m[1]!.toUpperCase()}.json`);
          if (fs.existsSync(p)) {
            return new Response(fs.readFileSync(p), {
              status: 200,
              headers: { "content-type": "application/json; charset=utf-8" },
            });
          }
        }
        return new Response("Not Found", { status: 404 });
      },
    },
    DB: mockDb,
    USER_LEAFS: ns,
  };

  const vaultFetcher = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input);
      const u = new URL(req.url);
      if (u.pathname.startsWith("/data/bsb/")) {
        return vaultEnv.ASSETS.fetch(req);
      }
      return workerDefault.fetch(req, vaultEnv as never);
    },
  } as unknown as Fetcher;

  const { ai, modeLabel } = createOptionalLiveCloudflareAi();
  const env: CaptureEnv = {
    VAULT: vaultFetcher,
    AI: ai,
    EMAIL_INGEST_DOMAIN: "in.localhost",
  };

  const getAddress = async (enableIfOff = false): Promise<string | null> => {
    const method = enableIfOff ? "POST" : "GET";
    const res = await handleCaptureFetch(
      new Request("http://127.0.0.1:4190/api/capture/email", {
        method,
        headers: { authorization: `Bearer ${tok.raw}` },
      }),
      env,
      engine,
    );
    const data = (await res.json()) as { enabled?: boolean; address?: string | null };
    return data.enabled ? (data.address ?? null) : null;
  };

  const getLeaf = async (): Promise<string> => {
    const res = await vaultFetcher.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        headers: { authorization: `Bearer ${tok.raw}` },
      }),
    );
    return res.text();
  };

  const sendRawEmail = async (rawBytes: Uint8Array, to: string, from = "my@remarkable.com") => {
    let rejected: string | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(rawBytes);
        c.close();
      },
    });
    const msg: InboundEmailMessageLike = {
      from,
      to,
      headers: new Headers(),
      raw: stream,
      rawSize: rawBytes.byteLength,
      setReject(reason) {
        rejected = reason;
      },
    };
    const result = await handleCaptureEmail(msg, env, engine);
    return { result, rejected };
  };

  return { ownerToken: tok.raw, env, modeLabel, getAddress, getLeaf, sendRawEmail };
}

function buildTextEml(opts: {
  from?: string;
  to: string;
  subject: string;
  body: string;
  messageId?: string;
}): Uint8Array {
  const raw = [
    `From: ${opts.from || "my@remarkable.com"}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${opts.messageId || `<local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@in.localhost>`}`,
    'Content-Type: text/plain; charset="utf-8"',
    "",
    opts.body,
    "",
  ].join("\r\n");
  return new TextEncoder().encode(raw);
}

function buildImageEml(opts: {
  to: string;
  subject: string;
  pngBytes: Uint8Array;
  filename: string;
  mimeType: string;
}): Uint8Array {
  const b64 = Buffer.from(opts.pngBytes).toString("base64");
  const raw = [
    "From: my@remarkable.com",
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <local-img-${Date.now()}@in.localhost>`,
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    `Content-Type: ${opts.mimeType}; name="${opts.filename}"`,
    `Content-Disposition: attachment; filename="${opts.filename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    b64,
    "--b1--",
    "",
  ].join("\r\n");
  return new TextEncoder().encode(raw);
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
};

const INBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Interleaf Email-to-.leaf Local Sandbox</title>
<style>
  :root { --bg:#f7f4ea; --surface:#fdfcf9; --ink:#18181a; --soft:#575654; --border:rgba(24,24,26,.16); --accent:#c33d29; --ok:#1d6840; --sumi:#1b1a18; --sumi-text:#f2ede2; }
  * { box-sizing:border-box; }
  body { margin:0; padding:1.5rem; background:var(--bg); color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  main { max-width:960px; margin:0 auto; display:grid; gap:1rem; }
  header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.5rem; }
  h1 { margin:0; font-size:1rem; letter-spacing:.08em; text-transform:uppercase; color:var(--accent); }
  .nav { display:flex; gap:.75rem; font-size:.86rem; }
  .nav a { color:var(--ink); text-decoration:none; padding:.25rem .55rem; border:1px solid var(--border); border-radius:4px; background:var(--surface); }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:1rem; align-items:start; }
  @media (max-width:760px) { .grid { grid-template-columns:1fr; } }
  .card { background:var(--surface); border:1px solid var(--border); border-radius:6px; padding:.9rem; display:grid; gap:.6rem; }
  .presets { display:flex; flex-wrap:wrap; gap:.4rem; }
  button { cursor:pointer; font:inherit; font-size:.82rem; font-weight:600; padding:.35rem .65rem; border-radius:4px; border:1px solid var(--border); background:var(--bg); color:var(--ink); }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fdfcf9; }
  input, textarea { width:100%; padding:.45rem .55rem; border:1px solid var(--border); border-radius:4px; background:var(--bg); color:var(--ink); font:inherit; font-size:.88rem; }
  textarea { font-family:Georgia,serif; min-height:110px; resize:vertical; }
  code.addr { display:block; padding:.45rem .6rem; background:var(--bg); border:1px solid var(--border); border-radius:4px; font-family:ui-monospace,Menlo,monospace; font-size:.76rem; overflow-x:auto; }
  pre { margin:0; padding:.85rem; background:var(--sumi); color:var(--sumi-text); border-radius:6px; font-family:ui-monospace,Menlo,monospace; font-size:.8rem; line-height:1.5; overflow:auto; max-height:460px; white-space:pre-wrap; }
  .status { font-size:.82rem; color:var(--soft); }
  .status.ok { color:var(--ok); }
  .status.err { color:var(--accent); }
  label.small { font-size:.78rem; color:var(--soft); display:flex; align-items:center; gap:.5rem; }
</style>
</head>
<body>
<main>
  <header>
    <h1>Email-to-.leaf Sandbox</h1>
    <div class="nav">
      <a href="/">Open Capture UI</a>
      <a href="/_local/leaf" target="_blank">Raw study.leaf</a>
    </div>
  </header>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap">
      <strong style="font-size:.85rem">Active ingest address</strong>
      <span id="ai-mode" class="status"></span>
    </div>
    <code id="addr" class="addr">loading…</code>
    <div class="presets">
      <button type="button" data-preset="remarkable">reMarkable text</button>
      <button type="button" data-preset="forward">Apple Mail forward</button>
      <button type="button" data-preset="dup">Send duplicate Message-ID</button>
      <button type="button" data-preset="pdf">Vector PDF (expect reject)</button>
    </div>
  </div>
  <div class="grid">
    <form id="send-form" class="card">
      <input id="from" value="my@remarkable.com" placeholder="From" />
      <input id="subject" value="Romans 8 #sermon" placeholder="Subject" />
      <input id="tag" placeholder="Optional +tag (e.g. morning)" />
      <textarea id="body">Romans 8:1
Forensic acquittal: no condemnation in Christ Jesus.
cf. John 3:18

Buy coffee filters after church

Sent from my reMarkable</textarea>
      <label class="small">Or upload .eml / .png: <input id="file" type="file" accept=".eml,.png,.jpg,.jpeg,.webp" /></label>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:.5rem">
        <span id="status" class="status"></span>
        <button type="submit" class="primary">Send Email</button>
      </div>
    </form>
    <div class="card">
      <strong style="font-size:.85rem">Live UserLeafDO (study.leaf)</strong>
      <pre id="leaf">loading…</pre>
    </div>
  </div>
</main>
<script>
const PRESETS = {
  remarkable: {
    from: "my@remarkable.com",
    subject: "Romans 8 #sermon",
    tag: "morning",
    body: "Romans 8:1\\nForensic acquittal: no condemnation in Christ Jesus.\\ncf. John 3:18\\n\\nBuy coffee filters after church\\n\\nSent from my reMarkable",
  },
  forward: {
    from: "dylan@example.com",
    subject: "Fwd: Psalm 23 #comfort",
    tag: "",
    body: "Psalm 23:1\\n\\nBegin forwarded message:\\n> From: Pastor Mark <pastor@church.org>\\n> Subject: Sunday Notes\\n> \\n> The Lord is my shepherd — I shall not want.\\n> Sent from my iPhone",
  },
};
const $ = (id) => document.getElementById(id);
async function refresh() {
  const s = await fetch("/_local/state").then((r) => r.json());
  $("addr").textContent = s.address || "(disabled — enable it in Capture UI at /)";
  $("ai-mode").textContent = s.modeLabel;
  $("leaf").textContent = s.leaf;
}
document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const p = btn.dataset.preset;
    if (p === "dup") {
      await sendPayload({ from: "my@remarkable.com", subject: "Romans 8", body: "Romans 8:28\\nGod works all things for good.", messageId: "<fixed-dup-test@in.localhost>" });
      return;
    }
    if (p === "pdf") {
      await sendPayload({ pdfTest: true, subject: "Genesis 1" });
      return;
    }
    const d = PRESETS[p];
    $("from").value = d.from; $("subject").value = d.subject; $("tag").value = d.tag; $("body").value = d.body;
  });
});
async function sendPayload(payload) {
  const st = $("status");
  st.className = "status";
  st.textContent = "Ingesting…";
  const res = await fetch("/_local/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const data = await res.json();
  st.className = "status " + (data.result?.ok ? "ok" : "err");
  st.textContent = (data.result?.status || "error") + (data.result?.detail ? " — " + data.result.detail : "");
  await refresh();
}
$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = $("file").files[0];
  if (f) {
    const fd = new FormData();
    fd.append("file", f);
    fd.append("subject", $("subject").value);
    fd.append("tag", $("tag").value);
    const st = $("status");
    st.className = "status"; st.textContent = "Ingesting file…";
    const data = await fetch("/_local/send", { method: "POST", body: fd }).then((r) => r.json());
    st.className = "status " + (data.result?.ok ? "ok" : "err");
    st.textContent = (data.result?.status || "error") + (data.result?.detail ? " — " + data.result.detail : "");
    $("file").value = "";
    await refresh();
    return;
  }
  await sendPayload({ from: $("from").value, subject: $("subject").value, tag: $("tag").value, body: $("body").value });
});
refresh();
</script>
</body>
</html>`;

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const sandbox = await createLocalSandbox();
  const address = await sandbox.getAddress(true);
  if (!address) throw new Error("Failed to enable local email ingest address.");

  // One-shot CLI modes: --eml, --png, --body, or --once
  if (args.eml || args.png || args.body || args.once) {
    console.log(`AI mode: ${sandbox.modeLabel}`);
    console.log(`Address: ${address}\n`);

    if (typeof args.eml === "string") {
      const bytes = new Uint8Array(fs.readFileSync(path.resolve(args.eml)));
      const { result, rejected } = await sandbox.sendRawEmail(bytes, address);
      console.log("Outcome:", JSON.stringify({ ...result, rejected }, null, 2));
    } else if (typeof args.png === "string") {
      const p = path.resolve(args.png);
      const ext = path.extname(p).toLowerCase();
      const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      const eml = buildImageEml({
        to: address,
        subject: typeof args.subject === "string" ? args.subject : "Romans 8",
        pngBytes: new Uint8Array(fs.readFileSync(p)),
        filename: path.basename(p),
        mimeType,
      });
      const { result, rejected } = await sandbox.sendRawEmail(eml, address);
      console.log("Outcome:", JSON.stringify({ ...result, rejected }, null, 2));
    } else if (typeof args.body === "string") {
      const eml = buildTextEml({
        to: address,
        subject: typeof args.subject === "string" ? args.subject : "Romans 8 #email",
        body: args.body,
      });
      const { result, rejected } = await sandbox.sendRawEmail(eml, address);
      console.log("Outcome:", JSON.stringify({ ...result, rejected }, null, 2));
    } else {
      const samples = [
        {
          label: "1. reMarkable converted text (+morning #sermon)",
          to: address.replace("@", "+morning@"),
          eml: buildTextEml({
            to: address.replace("@", "+morning@"),
            subject: "Romans 8 #sermon",
            body: "Romans 8:1\nForensic acquittal: no condemnation in Christ Jesus.\ncf. John 3:18\n\nSent from my reMarkable",
            messageId: "<demo-1@remarkable.com>",
          }),
        },
        {
          label: "2. Duplicate SMTP retry (same Message-ID)",
          to: address,
          eml: buildTextEml({
            to: address,
            subject: "Romans 8 #sermon",
            body: "Romans 8:1\nForensic acquittal: no condemnation in Christ Jesus.",
            messageId: "<demo-1@remarkable.com>",
          }),
        },
        {
          label: "3. Apple Mail forwarded notes",
          to: address,
          eml: buildTextEml({
            from: "dylan@example.com",
            to: address,
            subject: "Fwd: Psalm 23 #comfort",
            body: "Psalm 23:1\n\nBegin forwarded message:\n> From: Pastor <pastor@church.org>\n> \n> The Lord is my shepherd — I lack nothing.\n> Sent from my iPhone",
            messageId: "<demo-2@example.com>",
          }),
        },
      ];
      for (const s of samples) {
        const { result } = await sandbox.sendRawEmail(s.eml, s.to);
        console.log(`${s.label} -> status=${result.status} added=${result.added ?? 0} proof=${result.proofPassed ?? "-"}`);
      }
    }

    console.log("\n--- Live UserLeafDO study.leaf ---");
    console.log(await sandbox.getLeaf());
    return;
  }

  // Interactive local server mode
  const port = Number(args.port ?? 4190) || 4190;
  if (!fs.existsSync(path.join(CAPTURE_ASSETS_DIR, "index.html"))) {
    console.log("Building Capture UI assets once…");
    const built = Bun.spawnSync(["bunx", "vite", "build"], {
      cwd: path.resolve(REPO_ROOT, "capture"),
      stdio: "inherit",
    });
    if (built.exitCode !== 0) process.exit(built.exitCode);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);

      if (url.pathname === "/_local/inbox") {
        return new Response(INBOX_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === "/_local/leaf") {
        return new Response(await sandbox.getLeaf(), {
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      if (url.pathname === "/_local/state") {
        return Response.json({
          address: await sandbox.getAddress(false),
          modeLabel: sandbox.modeLabel,
          leaf: await sandbox.getLeaf(),
        });
      }
      if (url.pathname === "/_local/send" && request.method === "POST") {
        const activeAddr = await sandbox.getAddress(false);
        if (!activeAddr) {
          return Response.json({ result: { ok: false, status: "rejected", detail: "Email ingest is currently disabled." } });
        }
        const ct = (request.headers.get("content-type") ?? "").toLowerCase();
        if (ct.includes("multipart/form-data")) {
          const fd = await request.formData();
          const file = fd.get("file");
          const subject = String(fd.get("subject") ?? "Study Notes");
          const rawTag = String(fd.get("tag") ?? "").trim().replace(/^#+/, "");
          const to = rawTag ? activeAddr.replace("@", `+${rawTag}@`) : activeAddr;
          if (!file || typeof file === "string") {
            return Response.json({ result: { ok: false, status: "error", detail: "Missing file." } });
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const eml = file.name.toLowerCase().endsWith(".eml")
            ? bytes
            : buildImageEml({ to, subject, pngBytes: bytes, filename: file.name, mimeType: file.type || "image/png" });
          return Response.json(await sandbox.sendRawEmail(eml, to));
        }

        const body = (await request.json()) as {
          from?: string;
          subject?: string;
          tag?: string;
          body?: string;
          messageId?: string;
          pdfTest?: boolean;
        };
        const rawTag = (body.tag ?? "").trim().replace(/^#+/, "");
        const to = rawTag ? activeAddr.replace("@", `+${rawTag}@`) : activeAddr;
        const eml = body.pdfTest
          ? new TextEncoder().encode(
              [
                "From: my@remarkable.com",
                `To: ${to}`,
                `Subject: ${body.subject || "Genesis 1"}`,
                `Message-ID: <pdf-${Date.now()}@in.localhost>`,
                'Content-Type: multipart/mixed; boundary="p1"',
                "",
                "--p1",
                'Content-Type: application/pdf; name="notes.pdf"',
                'Content-Disposition: attachment; filename="notes.pdf"',
                "Content-Transfer-Encoding: base64",
                "",
                btoa("%PDF-1.7\n%%EOF"),
                "--p1--",
              ].join("\r\n"),
            )
          : buildTextEml({
              from: body.from,
              to,
              subject: body.subject || "Romans 8",
              body: body.body || "",
              messageId: body.messageId,
            });
        return Response.json(await sandbox.sendRawEmail(eml, to, body.from || "my@remarkable.com"));
      }

      // Proxy Capture Worker API routes with the pre-seeded local owner Bearer token
      if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
        const headers = new Headers(request.headers);
        if (!headers.has("authorization")) {
          headers.set("authorization", `Bearer ${sandbox.ownerToken}`);
        }
        const proxied = new Request(request.url, {
          method: request.method,
          headers,
          body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        });
        return handleCaptureFetch(proxied, sandbox.env, engine);
      }

      // Serve built Capture UI static assets
      const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      const filePath = path.resolve(CAPTURE_ASSETS_DIR, rel);
      if (filePath.startsWith(CAPTURE_ASSETS_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        return new Response(fs.readFileSync(filePath), {
          headers: { "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  console.log(`\nInterleaf Email-to-.leaf local sandbox ready (Ctrl+C to stop)`);
  console.log(`  Capture UI (signed in as Dylan):  http://127.0.0.1:${server.port}/`);
  console.log(`  Email Inbox Simulator:            http://127.0.0.1:${server.port}/_local/inbox`);
  console.log(`  Live UserLeafDO (study.leaf):     http://127.0.0.1:${server.port}/_local/leaf`);
  console.log(`  Active address:                   ${address}`);
  console.log(`  AI router:                        ${sandbox.modeLabel}\n`);
}

await main();
