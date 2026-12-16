import fs from "fs";
import path from "path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

function markdownNegotiation(): Plugin {
  const middleware = (
    req: { url?: string; headers?: Record<string, string | string[] | undefined> },
    res: { setHeader: (k: string, v: string) => void; end: (b: string) => void },
    next: () => void,
  ) => {
    const accept = String(req.headers?.accept ?? "");
    const urlPath = (req.url ?? "/").split("?")[0];
    if ((urlPath === "/" || urlPath === "/index.html") && accept.includes("text/markdown")) {
      const mdPath = path.resolve(process.cwd(), "public/index.md");
      if (fs.existsSync(mdPath)) {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Vary", "Accept");
        res.end(fs.readFileSync(mdPath, "utf8"));
        return;
      }
    }
    next();
  };

  return {
    name: "interleaf-markdown-negotiation",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [cloudflare(), markdownNegotiation()],
  server: {
    host: "0.0.0.0",
    port: 4179,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 4179,
    strictPort: true,
    allowedHosts: true,
  },
});
