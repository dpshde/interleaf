import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const CAPTURE_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Guard against accidentally bundling the root Interleaf Worker (`../worker/index.ts`)
 * if Vite is invoked outside `capture/`: `@cloudflare/vite-plugin` resolves
 * `cloudflare.config.ts` entrypoints relative to `process.cwd()`.
 */
function assertCaptureWorkerBundle(): Plugin {
  return {
    name: "interleaf-capture-worker-guard",
    buildStart() {
      if (path.resolve(process.cwd()) !== CAPTURE_DIR) {
        throw new Error(
          `capture/vite.config.ts must be invoked with cwd=${CAPTURE_DIR} (got ${process.cwd()}) so Cloudflare bundles capture/worker/index.ts instead of root worker/index.ts.`,
        );
      }
    },
    generateBundle(_options, bundle) {
      if (this.environment?.name !== "ssr") return;
      const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
      const combined = chunks.map((c) => c.code).join("\n");
      if (!combined.includes("/api/capture/route") || combined.includes("UserLeafDO")) {
        throw new Error(
          "Capture SSR bundle sanity check failed: expected capture/worker/index.ts (/api/capture/route), not root worker/index.ts (UserLeafDO).",
        );
      }
    },
  };
}

export default defineConfig({
  root: CAPTURE_DIR,
  plugins: [assertCaptureWorkerBundle(), cloudflare()],
  optimizeDeps: {
    exclude: ["onnxruntime-web"],
  },
  server: {
    host: "0.0.0.0",
    port: 4182,
    strictPort: true,
    allowedHosts: true,
    fs: {
      allow: [CAPTURE_DIR, path.resolve(CAPTURE_DIR, "../packages/interleaf")],
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 4182,
    strictPort: true,
    allowedHosts: true,
  },
});
