import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "interleaf-capture",
    compatibilityDate: "2026-10-15",
    entrypoint: "worker/index.ts",
    workersDev: true,
    domains: ["capture.interleaf.bible"],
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
      VAULT: bindings.worker({ worker: "interleaf" }),
      // Native Cloudflare edge rate limiters (per-user / per-IP abuse protection, zero DB overhead).
      AI_LIMITER: bindings.rateLimit({ namespace: "1001", simple: { limit: 12, period: 60 } }),
      OCR_LIMITER: bindings.rateLimit({ namespace: "1002", simple: { limit: 4, period: 60 } }),
      AUTH_LIMITER: bindings.rateLimit({ namespace: "1003", simple: { limit: 20, period: 60 } }),
    },
  },
});
