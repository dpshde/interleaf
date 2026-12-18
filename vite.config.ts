import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const wasmFilePath = path.resolve(process.cwd(), "src/core/interleaf_wasm.wasm");
const WASM_HASH = fs.existsSync(wasmFilePath)
  ? crypto.createHash("sha256").update(fs.readFileSync(wasmFilePath)).digest("hex").slice(0, 10)
  : "dev";
const searchPackBrPath = fs.existsSync(path.resolve(process.cwd(), "src/data/search-pack.json.br"))
  ? path.resolve(process.cwd(), "src/data/search-pack.json.br")
  : path.resolve(process.cwd(), "public/data/search-pack.json.br");
const SEARCH_PACK_HASH = fs.existsSync(searchPackBrPath)
  ? crypto.createHash("sha256").update(fs.readFileSync(searchPackBrPath)).digest("hex").slice(0, 10)
  : "dev";

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".leaf": "text/plain; charset=utf-8",
};

function markdownNegotiation(): Plugin {
  const middleware = (
    req: { url?: string; headers?: Record<string, string | string[] | undefined> },
    res: { setHeader: (k: string, v: string) => void; end: (b: string | Buffer) => void },
    next: () => void,
  ) => {
    const accept = String(req.headers?.accept ?? "");
    const rawUrl = req.url ?? "/";
    const [urlPath, queryString = ""] = rawUrl.split("?");
    const clean = urlPath.replace(/\/+$/, "") || "/";

    // Dev/preview support for Brotli-11 binary corpus pack (`/pack/corpus-web.ilpack`)
    if (clean === "/pack/corpus-web.ilpack") {
      const brPath = path.resolve(process.cwd(), "public/data/corpus-web.ilpack.br");
      if (fs.existsSync(brPath)) {
        const ae = String(req.headers?.["accept-encoding"] ?? "");
        const brBytes = fs.readFileSync(brPath);
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Vary", "Accept-Encoding");
        if (ae.includes("br")) {
          res.setHeader("Content-Encoding", "br");
          res.end(brBytes);
        } else {
          res.end(zlib.brotliDecompressSync(brBytes));
        }
        return;
      }
    }

    // Dev/preview support for Brotli-11 zero-ML v6-Det search pack (`/pack/search-pack.json`)
    if (clean === "/pack/search-pack.json") {
      const brPath = fs.existsSync(path.resolve(process.cwd(), "src/data/search-pack.json.br"))
        ? path.resolve(process.cwd(), "src/data/search-pack.json.br")
        : path.resolve(process.cwd(), "public/data/search-pack.json.br");
      if (fs.existsSync(brPath)) {
        const ae = String(req.headers?.["accept-encoding"] ?? "");
        const brBytes = fs.readFileSync(brPath);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Vary", "Accept-Encoding");
        if (ae.includes("br")) {
          res.setHeader("Content-Encoding", "br");
          res.end(brBytes);
        } else {
          res.end(zlib.brotliDecompressSync(brBytes));
        }
        return;
      }
    }

    // Dev/preview support for `/docs/search.json?q=...`
    if (clean === "/docs/search.json" && queryString) {
      const params = new URLSearchParams(queryString);
      const q = (params.get("q") ?? "").trim().toLowerCase();
      const idxPath = path.resolve(process.cwd(), "public/docs/search.json");
      if (q && fs.existsSync(idxPath)) {
        const entries = JSON.parse(fs.readFileSync(idxPath, "utf8")) as Array<{
          url: string;
          markdown: string;
          page: string;
          heading: string;
          text: string;
        }>;
        const terms = q.split(/\s+/).filter(Boolean);
        const matches = entries
          .filter((e) => {
            const hay = `${e.page} ${e.heading} ${e.text}`.toLowerCase();
            return terms.every((t) => hay.includes(t));
          })
          .slice(0, 20)
          .map(({ url, markdown, page, heading, text }) => ({ url, markdown, page, heading, text }));
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(matches));
        return;
      }
    }

    // Markdown content negotiation for `/`, `/docs/*`, `/about`, `/contact`, `/privacy`
    if (accept.includes("text/markdown")) {
      let mdRel: string | null = null;
      if (clean === "/" || clean === "/index.html") {
        mdRel = "public/index.md";
      } else if (clean === "/docs") {
        mdRel = "public/docs/index.md";
      } else if (clean === "/about" || clean === "/contact" || clean === "/privacy") {
        mdRel = `public${clean}.md`;
      } else if (clean.startsWith("/docs/") && !/\.[a-z0-9]+$/i.test(clean)) {
        mdRel = `public${clean}.md`;
      }
      if (mdRel) {
        const mdPath = path.resolve(process.cwd(), mdRel);
        if (fs.existsSync(mdPath)) {
          res.setHeader("Content-Type", "text/markdown; charset=utf-8");
          res.setHeader("Vary", "Accept");
          res.end(fs.readFileSync(mdPath, "utf8"));
          return;
        }
      }
    }

    // Serve static docs & trust pages directly from public/ before Cloudflare SPA fallback
    if (
      clean === "/docs" ||
      clean.startsWith("/docs/") ||
      clean === "/about" ||
      clean === "/contact" ||
      clean === "/privacy"
    ) {
      const rel = clean.replace(/^\//, "");
      const directFile = path.resolve(process.cwd(), "public", rel);
      const indexFile = path.resolve(process.cwd(), "public", rel, "index.html");
      const target =
        fs.existsSync(directFile) && fs.statSync(directFile).isFile()
          ? directFile
          : fs.existsSync(indexFile)
            ? indexFile
            : null;
      if (target) {
        const ext = path.extname(target).toLowerCase();
        res.setHeader("Content-Type", STATIC_MIME[ext] ?? "application/octet-stream");
        res.setHeader("Vary", "Accept");
        res.end(fs.readFileSync(target));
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

function wasmPreloadHtml(): Plugin {
  const wasmHref = `/interleaf_wasm.wasm?v=${WASM_HASH}`;
  return {
    name: "interleaf-wasm-preload",
    transformIndexHtml() {
      return [
        {
          tag: "link",
          attrs: {
            rel: "preload",
            href: wasmHref,
            as: "fetch",
            crossorigin: "",
          },
          injectTo: "head",
        },
      ];
    },
  };
}

export default defineConfig({
  define: {
    "import.meta.env.VITE_WASM_HASH": JSON.stringify(WASM_HASH),
    "import.meta.env.VITE_SEARCH_PACK_HASH": JSON.stringify(SEARCH_PACK_HASH),
  },
  plugins: [wasmPreloadHtml(), markdownNegotiation(), cloudflare()],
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
