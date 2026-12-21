import { bindings, defineConfig, exports, triggers } from "cf/config";

// Shared D1 identity directory donated from route.bible (`selah-vault-auth`).
// Preserves existing WebAuthn passkeys (`rpId: "route.bible"`), Apple/Google links, and email accounts.
const AUTH_D1_NAME = "selah-vault-auth";
const AUTH_D1_ID = "a11255b0-2b5a-4174-9148-4c96be0d3a2a";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "interleaf",
    compatibilityDate: "2026-10-15",
    entrypoint: "worker/index.ts",
    workersDev: true,
    domains: [
      "interleaf.bible",
      "www.interleaf.bible",
      "account.route.bible",
      "vault.selah.tools",
      "sync.selah.tools",
    ],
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
      DB: bindings.d1({
        name: AUTH_D1_NAME,
        id: AUTH_D1_ID,
      }),
      USER_LEAFS: bindings.durableObject({ worker: "interleaf", exportName: "UserLeafDO" }),
      // Optional R2 bucket hosting Ad-Hoc signed iOS OTA builds (`/ios/`, `/ios/manifest.plist`, `/ios/Interleaf.ipa`).
      OTA_BUCKET: bindings.r2({ name: "interleaf-ota" }),
      // Public R2 bucket hosting pre-compressed (Brotli-11 / Gzip-9) open `.leaf` study library (`/library/*`).
      LIBRARY_BUCKET: bindings.r2({ name: "interleaf-library" }),
      // Optional transition bridge forwarding legacy route.bible `/v2/circles*`, `/v2/profile*`,
      // and `/u/:handle/avatar` requests from already-shipped iOS builds to `route-bible`
      // (which owns `route-bible-social` D1). Self-hosted Interleaf deployments omit this binding.
      ROUTE_BIBLE: bindings.worker({ worker: "route-bible" }),
    },
  },
}));
