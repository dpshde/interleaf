import { bindings, defineConfig, triggers } from "cf/config";

function envStr(key: string): string | undefined {
  const val = process.env[key]?.trim();
  return val ? val : undefined;
}

function envList(key: string): string[] {
  return (process.env[key] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const WORKER_NAME = envStr("INTERLEAF_CAPTURE_WORKER_NAME") ?? "interleaf-capture";
const DOMAINS = envList("INTERLEAF_CAPTURE_DOMAINS");
const VAULT_WORKER = envStr("INTERLEAF_VAULT_WORKER");
const EMAIL_INGEST_DOMAIN = envStr("INTERLEAF_CAPTURE_EMAIL_DOMAIN");

export default defineConfig({
  worker: {
    name: WORKER_NAME,
    compatibilityDate: "2026-10-15",
    entrypoint: "worker/index.ts",
    workersDev: true,
    ...(DOMAINS.length > 0 ? { domains: DOMAINS } : {}),
    ...(EMAIL_INGEST_DOMAIN
      ? { triggers: [triggers.email({ addresses: [`*@${EMAIL_INGEST_DOMAIN}`] })] }
      : {}),
    observability: {
      enabled: true,
      redactQueryString: true,
      issues: { enabled: true },
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
      runWorkerFirst: [
        "/api/*",
        "/auth/*",
        "/health",
      ],
    },
    env: {
      ASSETS: bindings.assets(),
      // Cloudflare Workers AI for Whisper STT + zero-prose Gemma 4 26B filter & ref router.
      AI: bindings.ai(),
      // Optional zero-latency RPC into stateful `interleaf` Worker (UserLeafDO + shared passkey/session auth).
      // Self-hosted / standalone deployments work without VAULT via zero-account `.leaf` download/copy.
      ...(VAULT_WORKER ? { VAULT: bindings.worker({ worker: VAULT_WORKER }) } : {}),
      // Optional inbound Email Routing domain (`*@<domain>` -> Email Worker `email()` handler).
      ...(EMAIL_INGEST_DOMAIN ? { EMAIL_INGEST_DOMAIN: bindings.text(EMAIL_INGEST_DOMAIN) } : {}),
      // Native Cloudflare edge rate limiters (per-user / per-IP abuse protection, zero DB overhead).
      AI_LIMITER: bindings.rateLimit({ namespace: "1001", simple: { limit: 12, period: 60 } }),
      OCR_LIMITER: bindings.rateLimit({ namespace: "1002", simple: { limit: 4, period: 60 } }),
      AUTH_LIMITER: bindings.rateLimit({ namespace: "1003", simple: { limit: 20, period: 60 } }),
    },
  },
});
