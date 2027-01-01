import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";
import { renderLandingSsrHtml } from "./src/landing/landing-ssr";

const PKG_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")) as {
      version?: string;
    };
    return pkg.version || "0.1.0";
  } catch {
    return "0.1.0";
  }
})();

const wasmFilePath = path.resolve(process.cwd(), "src/core/interleaf_wasm.wasm");
const WASM_HASH = fs.existsSync(wasmFilePath)
  ? crypto.createHash("sha256").update(fs.readFileSync(wasmFilePath)).digest("hex").slice(0, 10)
  : "dev";
const readerWasmFilePath = path.resolve(process.cwd(), "src/core/interleaf_reader.wasm");
const HAS_READER_WASM = fs.existsSync(readerWasmFilePath);
const READER_WASM_HASH = HAS_READER_WASM
  ? crypto.createHash("sha256").update(fs.readFileSync(readerWasmFilePath)).digest("hex").slice(0, 10)
  : "";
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
      } else if (clean === "/ql" || clean === "/query") {
        mdRel = "public/docs/automate/library-api.md";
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
  const wasmHref = HAS_READER_WASM
    ? `/interleaf_reader.wasm?v=${READER_WASM_HASH}`
    : `/interleaf_wasm.wasm?v=${WASM_HASH}`;
  return {
    name: "interleaf-wasm-preload",
    enforce: "post",
    transformIndexHtml(html, ctx) {
      // Do not preload the WASM binary on /landing — landing is pre-rendered
      // at build time so 100% of first-100ms bandwidth goes to hero fonts & plates.
      if (ctx.path.includes("landing")) return html;

      let out = html;
      const headTags: string[] = [
        `<link rel="preload" href="${wasmHref}" as="fetch" crossorigin />`,
      ];

      if (ctx.bundle) {
        // 1. Preload the Reader App chunk so JS downloads in parallel with WASM on RTT #1
        //    (modulepreload fetches + compiles without executing until import("./App") runs).
        //    Skip for `/ql` which is a standalone lightweight workbench without `App.tsx`.
        if (!ctx.path.includes("ql")) {
          for (const fileName of Object.keys(ctx.bundle)) {
            if (/^assets\/App-[^/]+\.js$/.test(fileName)) {
              headTags.push(`<link rel="modulepreload" href="/${fileName}" />`);
              break;
            }
          }
        }

        // 2. Inline the tiny minified critical Layer 0 Reader CSS into <head> so first paint
        //    has ZERO render-blocking CSS RTT (matches /landing's zero-RTT CSS strategy).
        out = out.replace(
          /<link\s+rel="stylesheet"[^>]*href="\/([^"]+\.css)"[^>]*>/g,
          (match, cssPath: string) => {
            const asset = ctx.bundle?.[cssPath];
            if (asset && asset.type === "asset") {
              const cssSource =
                typeof asset.source === "string"
                  ? asset.source
                  : Buffer.from(asset.source).toString("utf8");
              return `<style id="il-reader-css">${cssSource}</style>`;
            }
            return match;
          },
        );
      }

      return out.replace("</head>", `    ${headTags.join("\n    ")}\n  </head>`);
    },
  };
}

function landingSsrPlugin(): Plugin {
  let cachedSsrHtml: string | null = null;
  const getSsrHtml = async (): Promise<string> => {
    if (cachedSsrHtml === null) {
      cachedSsrHtml = await renderLandingSsrHtml();
    }
    return cachedSsrHtml;
  };

  return {
    name: "interleaf-landing-ssr",
    enforce: "post",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === "/landing" || req.url?.startsWith("/landing?")) {
          req.url = req.url.replace(/^\/landing/, "/landing/index.html");
        } else if (req.url === "/ql" || req.url?.startsWith("/ql?") || req.url === "/ql/") {
          req.url = req.url.replace(/^\/ql\/?/, "/ql/index.html");
        } else if (req.url === "/query" || req.url?.startsWith("/query?") || req.url === "/query/") {
          req.url = req.url.replace(/^\/query\/?/, "/ql/index.html");
        }
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === "/landing" || req.url?.startsWith("/landing?")) {
          req.url = req.url.replace(/^\/landing/, "/landing/index.html");
        } else if (req.url === "/ql" || req.url?.startsWith("/ql?") || req.url === "/ql/") {
          req.url = req.url.replace(/^\/ql\/?/, "/ql/index.html");
        } else if (req.url === "/query" || req.url?.startsWith("/query?") || req.url === "/query/") {
          req.url = req.url.replace(/^\/query\/?/, "/ql/index.html");
        }
        next();
      });
    },
    async transformIndexHtml(html, ctx) {
      if (!ctx.path.includes("landing")) return html;

      let out = html.replace("<!--INTERLEAF_LANDING_SSR-->", await getSsrHtml());

      if (ctx.bundle) {
        // 1. Preload hero texture plates at byte 500 of <head> (parallel with fonts on RTT #1)
        const platePreloads: string[] = [];
        for (const fileName of Object.keys(ctx.bundle)) {
          if (/vermilion-kozo[^/]*\.webp$/i.test(fileName) || /washi-cream[^/]*\.webp$/i.test(fileName)) {
            platePreloads.push(
              `<link rel="preload" href="/${fileName}" as="image" type="image/webp" fetchpriority="high" />`,
            );
          }
        }
        out = out.replace("<!--INTERLEAF_LANDING_PLATE_PRELOADS-->", platePreloads.join("\n    "));

        // 2. Inline the minified landing CSS directly into <head> so first paint needs ZERO CSS RTT
        out = out.replace(
          /<link\s+rel="stylesheet"[^>]*href="\/([^"]+\.css)"[^>]*>/g,
          (match, cssPath: string) => {
            const asset = ctx.bundle?.[cssPath];
            if (asset && asset.type === "asset") {
              const cssSource =
                typeof asset.source === "string"
                  ? asset.source
                  : Buffer.from(asset.source).toString("utf8");
              return `<style id="il-landing-css">${cssSource}</style>`;
            }
            return match;
          },
        );
      } else {
        out = out.replace("<!--INTERLEAF_LANDING_PLATE_PRELOADS-->", "");
      }

      return out;
    },
  };
}

function seoVersionPlugin(): Plugin {
  return {
    name: "interleaf-seo-version",
    transformIndexHtml(html) {
      return html.replace(
        /"softwareVersion":\s*"[^"]+"/g,
        `"softwareVersion": ${JSON.stringify(PKG_VERSION)}`,
      );
    },
  };
}

export default defineConfig({
  define: {
    "import.meta.env.VITE_WASM_HASH": JSON.stringify(WASM_HASH),
    "import.meta.env.VITE_READER_WASM_HASH": JSON.stringify(READER_WASM_HASH),
    "import.meta.env.VITE_SEARCH_PACK_HASH": JSON.stringify(SEARCH_PACK_HASH),
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            main: path.resolve(process.cwd(), "index.html"),
            landing: path.resolve(process.cwd(), "landing/index.html"),
            ql: path.resolve(process.cwd(), "ql/index.html"),
          },
        },
      },
    },
  },
  plugins: [seoVersionPlugin(), wasmPreloadHtml(), landingSsrPlugin(), markdownNegotiation(), cloudflare()],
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
