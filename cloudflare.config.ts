import { bindings, defineConfig, exports, triggers } from "cf/config";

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

// Deployment-specific bindings and custom domains are configured via environment variables
// (see `.env.example` and `docs/workflows/self-hosting.md`) so the tracked repo config works
// cleanly out-of-the-box for any self-hosted Cloudflare Workers or `workerd` deployment.
const WORKER_NAME = envStr("INTERLEAF_WORKER_NAME") ?? "interleaf";
const DOMAINS = envList("INTERLEAF_DOMAINS");
const AUTH_D1_ID = envStr("INTERLEAF_AUTH_D1_ID");
const AUTH_D1_NAME = envStr("INTERLEAF_AUTH_D1_NAME") ?? "interleaf-auth";
const OTA_R2_BUCKET = envStr("INTERLEAF_OTA_R2_BUCKET");
const LIBRARY_R2_BUCKET = envStr("INTERLEAF_LIBRARY_R2_BUCKET");
const ROUTE_BIBLE_WORKER = envStr("INTERLEAF_ROUTE_BIBLE_WORKER");
const EMAIL_INGEST_DOMAIN = envStr("INTERLEAF_CAPTURE_EMAIL_DOMAIN");
const SSH_HOST = envStr("INTERLEAF_SSH_HOST");

export default defineConfig(({ mode }) => ({
  worker: {
    name: WORKER_NAME,
    compatibilityDate: "2026-10-15",
    entrypoint: "worker/index.ts",
    workersDev: true,
    ...(DOMAINS.length > 0 ? { domains: DOMAINS } : {}),
    observability: {
      enabled: true,
      redactQueryString: true,
      issues: { enabled: true },
    },
    ...(mode === "preview"
      ? {}
      : { triggers: [triggers.scheduled({ schedule: "0 4 * * *" })] }),
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
      runWorkerFirst: [
        "/*",
        "!/assets/*",
        "!/fonts/*",
        "!/data/*",
        "!/vectors/*",
        "!/examples/*",
        "!/editors/*",
        "!/skills/*",
        "!/interleaf_wasm.wasm",
        "!/interleaf-core.mjs",
        "!/interleaf-core.d.ts",
        "!/sw.js",
        "!/manifest.webmanifest",
        "!/favicon*",
        "!/icon-*",
        "!/apple-touch-icon.png",
        "!/og.png",
        "!/robots.txt",
        "!/sitemap.xml",
        "!/llms.txt",
        "!/version.json",
        "!/SPEC.md",
        "!/docs/docs.css",
        "!/docs/docs.js",
        "!/docs/docs-embed.js",
        "!/docs/pages.json",
        "!/docs/llms-full.txt",
        "!/docs/*.md",
        "!/docs/*/*.md",
      ],
    },
    exports: {
      UserLeafDO: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      ...(AUTH_D1_ID
        ? {
            DB: bindings.d1({
              name: AUTH_D1_NAME,
              id: AUTH_D1_ID,
            }),
          }
        : {}),
      USER_LEAFS: bindings.durableObject({ worker: WORKER_NAME, exportName: "UserLeafDO" }),
      ...(OTA_R2_BUCKET ? { OTA_BUCKET: bindings.r2({ name: OTA_R2_BUCKET }) } : {}),
      ...(LIBRARY_R2_BUCKET ? { LIBRARY_BUCKET: bindings.r2({ name: LIBRARY_R2_BUCKET }) } : {}),
      ...(ROUTE_BIBLE_WORKER ? { ROUTE_BIBLE: bindings.worker({ worker: ROUTE_BIBLE_WORKER }) } : {}),
      ...(EMAIL_INGEST_DOMAIN ? { EMAIL_INGEST_DOMAIN: bindings.text(EMAIL_INGEST_DOMAIN) } : {}),
      ...(SSH_HOST ? { SSH_HOST: bindings.text(SSH_HOST) } : {}),
    },
  },
}));
