import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "interleaf",
    compatibilityDate: "2026-10-15",
    entrypoint: "worker/index.ts",
    workersDev: true,
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/assets/*"],
    },
    env: {
      ASSETS: bindings.assets(),
    },
  },
});
