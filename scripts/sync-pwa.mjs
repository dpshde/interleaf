import crypto from "crypto";
import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "assets", "pwa");
const PUBLIC_DIR = path.join(ROOT, "public");

fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// 1. Copy raster PNG & ICO PWA icons into public/
if (fs.existsSync(SRC_DIR)) {
  for (const name of fs.readdirSync(SRC_DIR)) {
    if (name.startsWith(".")) continue;
    fs.copyFileSync(path.join(SRC_DIR, name), path.join(PUBLIC_DIR, name));
  }
}

// 2. Emit Web App Manifest (/manifest.webmanifest)
const manifest = {
  id: "/",
  name: "Interleaf",
  short_name: "Interleaf",
  description: "A lifelong digital Bible in one plain-text .leaf file you own outright.",
  lang: "en",
  dir: "ltr",
  start_url: "/",
  scope: "/",
  display: "standalone",
  display_override: ["standalone", "minimal-ui"],
  launch_handler: {
    client_mode: "focus-existing",
  },
  orientation: "any",
  background_color: "#fdfcf9",
  theme_color: "#fdfcf9",
  categories: ["books", "education", "productivity"],
  icons: [
    { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
  shortcuts: [
    {
      name: "Open Reader",
      short_name: "Reader",
      url: "/",
      icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    },
    {
      name: "Graph View",
      short_name: "Graph",
      url: "/graph",
      icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    },
  ],
};

fs.writeFileSync(
  path.join(PUBLIC_DIR, "manifest.webmanifest"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

// 3. Emit zero-dependency offline-capable Service Worker (/sw.js)
let corpusVersion = "v2";
const seedPath = path.join(ROOT, "src", "data", "corpus-seed.json");
if (fs.existsSync(seedPath)) {
  try {
    const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
    if (typeof seed.corpusVersion === "string" && seed.corpusVersion.trim()) {
      corpusVersion = seed.corpusVersion.trim();
    }
  } catch {
    // Keep default corpusVersion fallback
  }
}

const assetHash = crypto.createHash("sha256");
for (const file of [
  path.join(ROOT, "package.json"),
  path.join(ROOT, "index.html"),
  path.join(ROOT, "src", "main.ts"),
  path.join(ROOT, "src", "App.ts"),
  path.join(ROOT, "src", "styles.css"),
  path.join(ROOT, "src", "styles-panels.css"),
  path.join(ROOT, "src", "core", "interleaf_wasm.wasm"),
  path.join(PUBLIC_DIR, "manifest.webmanifest"),
  path.join(PUBLIC_DIR, "favicon.svg"),
  path.join(PUBLIC_DIR, "favicon-32.png"),
  path.join(PUBLIC_DIR, "favicon.ico"),
  path.join(PUBLIC_DIR, "apple-touch-icon.png"),
  path.join(PUBLIC_DIR, "icon-192.png"),
  path.join(PUBLIC_DIR, "icon-512.png"),
  path.join(PUBLIC_DIR, "icon-maskable-512.png"),
]) {
  if (fs.existsSync(file)) {
    assetHash.update(path.basename(file)).update(fs.readFileSync(file));
  }
}
const assetVersion = assetHash.digest("hex").slice(0, 8);

const swJs = `const CACHE_NAME = "interleaf-pwa-v4-${corpusVersion}-${assetVersion}";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/favicon.svg?v=9i",
  "/fonts/Newsreader-Variable.woff2",
  "/fonts/Newsreader-Italic-Variable.woff2",
  "/fonts/SourceSans3-Variable.woff2",
  "/fonts/HelixMono-Regular.woff2",
];
const OFFLINE_DATA_URLS = [
  "/pack/corpus-web.ilpack?v=${corpusVersion}",
  "/data/rb-suggestions.json",
  "/SPEC.md",
  "/favicon-32.png?v=9i",
  "/apple-touch-icon.png?v=9i",
  "/icon-192.png",
  "/icon-512.png",
  "/fonts/HelixMono-Medium.woff2",
  "/fonts/HelixMono-SemiBold.woff2",
  "/fonts/HelixMono-Bold.woff2",
  "/fonts/Puritan-Regular.woff2",
  "/fonts/Puritan-Bold.woff2",
  "/fonts/Literata-Variable.woff2",
  "/fonts/Literata-Italic.woff2",
];

let offlineWarmPromise = null;

function warmOfflineCache() {
  if (offlineWarmPromise) return offlineWarmPromise;
  offlineWarmPromise = caches
    .open(CACHE_NAME)
    .then(async (cache) => {
      for (const url of OFFLINE_DATA_URLS) {
        try {
          const hit = await cache.match(url);
          if (!hit) await cache.add(url);
        } catch {
          // Ignore individual offline warm-up failures
        }
      }
    })
    .catch(() => {
      offlineWarmPromise = null;
    });
  return offlineWarmPromise;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "interleaf:warm-offline") {
    event.waitUntil(warmOfflineCache());
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  if (url.origin !== self.location.origin) return;

  // Never cache live auth, sync, API, or OAuth endpoints
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/oauth/") ||
    url.pathname.startsWith("/v1/") ||
    url.pathname.startsWith("/v2/") ||
    url.pathname.startsWith("/ws")
  ) {
    return;
  }

  // Navigation requests:
  // - /docs/* uses stale-while-revalidate for sub-10ms repeat loads while refreshing silently
  // - Reader (/) & other routes stay network-first so new deploys never serve stale hashed chunk HTML,
  //   with cached app shell fallback for offline reading
  if (req.mode === "navigate") {
    if (url.pathname === "/docs" || url.pathname.startsWith("/docs/")) {
      event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
          const cached = await cache.match(req);
          const network = fetch(req)
            .then((res) => {
              if (res.ok) {
                cache.put(req, res.clone()).catch(() => undefined);
              }
              return res;
            })
            .catch(() => cached || Response.error());
          return cached || network;
        }),
      );
      return;
    }
    event.respondWith(
      fetch(req.url, { cache: "no-cache", credentials: "same-origin", redirect: "follow" })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          return (await caches.match("/")) || Response.error();
        }),
    );
    return;
  }

  // Static assets, self-hosted fonts, WASM, Bible corpus pack (/pack/) & shards (/data/), skills & icons: stale-while-revalidate
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/pack/") ||
    url.pathname.startsWith("/data/") ||
    url.pathname.startsWith("/skills/") ||
    url.pathname === "/SPEC.md" ||
    url.pathname.endsWith(".wasm") ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".webp") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".ico") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".json") ||
    url.pathname.endsWith(".webmanifest")
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const network = fetch(req)
          .then((res) => {
            if (res.ok) {
              cache.put(req, res.clone()).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached || Response.error());
        return cached || network;
      }),
    );
  }
});
`;

fs.writeFileSync(path.join(PUBLIC_DIR, "sw.js"), swJs);
console.log("Synced Interleaf PWA assets (manifest.webmanifest, sw.js, PNG/ICO icons) into public/");
