import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { initInterleafWasm } from "./core/wasm-bridge";
import { handleEarlyYouVersionHandoff } from "./core/youversion-import";
import "./styles.css";

const READER_TITLE = "Interleaf | Plain-Text Bible Study Language & Reader";

function syncPwaThemeChrome(): void {
  const isInk = document.documentElement.classList.contains("theme-ink");
  const bgColor = isInk ? "#1b1a18" : "#fdfcf9";
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta && themeMeta.content !== bgColor) {
    themeMeta.content = bgColor;
  }
  const statusMeta = document.querySelector<HTMLMetaElement>(
    'meta[name="apple-mobile-web-app-status-bar-style"]',
  );
  if (statusMeta) {
    statusMeta.content = isInk ? "black-translucent" : "default";
  }
}

const CHUNK_RELOAD_KEY = "il.chunkReloadAt";

function recoverFromStaleChunkError(): void {
  if (typeof window === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
    if (Date.now() - last < 15_000) return;
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Ignore restricted sessionStorage
  }
  const reload = () => window.location.reload();
  if (typeof caches !== "undefined") {
    void caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.open(k).then((c) => c.delete("/")))))
      .finally(reload);
  } else {
    reload();
  }
}

function isStaleChunkError(reason: unknown): boolean {
  const msg =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : "";
  return (
    msg.includes("Failed to fetch dynamically imported module") ||
    msg.includes("Importing a module script failed") ||
    msg.includes("Unable to preload CSS") ||
    msg.includes("error loading dynamically imported module")
  );
}

if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    event.preventDefault();
    recoverFromStaleChunkError();
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (isStaleChunkError(event.reason)) {
      event.preventDefault();
      recoverFromStaleChunkError();
    }
  });
}

function registerPwaServiceWorker(): void {
  if (typeof navigator === "undefined") return;
  if (navigator.storage && typeof navigator.storage.persist === "function") {
    void navigator.storage.persist().catch(() => undefined);
  }
  if (!("serviceWorker" in navigator)) return;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Ignore restricted or private browsing contexts
    });
  });
}

function readSavedReaderTheme(): "paper" | "ink" {
  try {
    const raw = window.localStorage.getItem("interleaf.workspace.v1");
    if (raw) {
      const parsed = JSON.parse(raw) as { theme?: string };
      if (parsed.theme === "ink") return "ink";
    }
  } catch {
    // Ignore restricted storage
  }
  return "paper";
}

interface ReaderHandoffApi {
  readonly ready: Promise<void>;
  readonly isReady: () => boolean;
  readonly mount: (host: HTMLElement) => Promise<void>;
}

interface InterleafWindow extends Window {
  __INTERLEAF_DOCS_SHELL__?: boolean;
  __INTERLEAF_READER_HANDOFF__?: ReaderHandoffApi;
}

const win = window as InterleafWindow;

if (win.__INTERLEAF_DOCS_SHELL__) {
  // Imported in the background from /docs/* to pre-initialize WASM and evaluate
  // the Reader module graph without touching the docs DOM or theme chrome.
  registerPwaServiceWorker();
  let appModule: typeof import("./App") | null = null;
  let mounted = false;
  const ready = initInterleafWasm()
    .then(() => import("./App"))
    .then((mod) => {
      appModule = mod;
    });

  const guardDocsTheme = (): void => {
    const view = document.documentElement.dataset.ilActiveView;
    if (view === "docs" || view === "landing") {
      if (document.documentElement.classList.contains("theme-ink")) {
        document.documentElement.classList.remove("theme-ink");
      }
      return;
    }
    syncPwaThemeChrome();
  };

  win.__INTERLEAF_READER_HANDOFF__ = {
    ready,
    isReady: () => appModule !== null,
    mount: async (host: HTMLElement): Promise<void> => {
      if (mounted) return;
      if (!appModule) {
        await ready;
      }
      if (mounted || !appModule) return;
      mounted = true;
      guardDocsTheme();
      new MutationObserver(guardDocsTheme).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      host.innerHTML = "";
      Effect.runFork(Layer.launch(BrowserHost.mount(appModule.App, {}, host)));
    },
  };
} else {
  syncPwaThemeChrome();
  new MutationObserver(syncPwaThemeChrome).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  registerPwaServiceWorker();

  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount container");
  }

  if (handleEarlyYouVersionHandoff()) {
    // Hop 1 top-level navigation to YouVersion /auth/callback is in flight; skip app boot.
  } else {
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  void initInterleafWasm().then(() => {
    if (pathname === "/landing") {
      root.innerHTML = "";
      const savedReaderTheme = readSavedReaderTheme();

      const landingHost = document.createElement("div");
      landingHost.id = "il-landing-host";
      const readerHost = document.createElement("div");
      readerHost.id = "il-reader-host";
      readerHost.className = "il-view-concealed";
      readerHost.inert = true;

      root.appendChild(landingHost);
      root.appendChild(readerHost);

      let activeView: "landing" | "reader" = "landing";
      let readerMounted = false;
      let landingHandle: { readonly pause: () => void; readonly resume: () => void } | null = null;

      // Keep landing light while the concealed Reader pre-mounts in the background
      const themeGuard = new MutationObserver(() => {
        if (activeView === "landing" && document.documentElement.classList.contains("theme-ink")) {
          document.documentElement.classList.remove("theme-ink");
        }
      });
      themeGuard.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

      const ensureReaderMounted = (): void => {
        if (readerMounted) return;
        readerMounted = true;
        void import("./App").then(({ App }) => {
          Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, readerHost)));
        });
      };

      const showReader = (pushHistory: boolean): void => {
        if (activeView === "reader") return;
        activeView = "reader";
        landingHost.hidden = true;
        landingHost.inert = true;
        document.documentElement.classList.remove("il-landing-snap");
        if (savedReaderTheme === "ink") {
          document.documentElement.classList.add("theme-ink");
        }
        readerHost.classList.remove("il-view-concealed");
        readerHost.inert = false;
        ensureReaderMounted();
        landingHandle?.pause();
        queueMicrotask(() => {
          if (activeView !== "reader") return;
          document.title = READER_TITLE;
          if (pushHistory) {
            try {
              window.history.pushState({ view: "reader" }, "", "/");
            } catch {
              // Ignore history restrictions
            }
          }
        });
      };

      const showLanding = (): void => {
        if (activeView === "landing") return;
        activeView = "landing";
        readerHost.classList.add("il-view-concealed");
        readerHost.inert = true;
        landingHost.hidden = false;
        landingHost.inert = false;
        landingHandle?.resume();
      };

      void Promise.all([import("./landing/landing.css"), import("./landing/landing-page")]).then(([, { mountLandingPage }]) => {
        landingHandle = mountLandingPage(landingHost, {
          onOpenReader: () => showReader(true),
          isActive: () => activeView === "landing",
        });

        // Registered after landing's window keydown listener and before App mounts so
        // hidden Reader shortcuts never fire while the visitor is on /landing.
        window.addEventListener("keydown", (ev) => {
          if (activeView === "landing") {
            ev.stopImmediatePropagation();
          }
        });

        // Pre-mount the Reader during idle so clicking "Open Reader" switches in <= 1 ms
        const scheduleIdle =
          typeof window.requestIdleCallback === "function"
            ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 300 })
            : (cb: () => void) => window.setTimeout(cb, 120);
        scheduleIdle(() => {
          ensureReaderMounted();
        });

        // Also warm immediately on hover/focus of any Reader CTA if idle hasn't fired yet
        landingHost.addEventListener(
          "pointerenter",
          (ev) => {
            if ((ev.target as HTMLElement | null)?.closest?.('a[href="/"]')) {
              ensureReaderMounted();
            }
          },
          true,
        );
      });

      window.addEventListener("popstate", () => {
        const nextPath = window.location.pathname.replace(/\/+$/, "") || "/";
        if (nextPath === "/landing") {
          showLanding();
        } else {
          showReader(false);
        }
      });
    } else if (pathname === "/s" || pathname === "/share") {
      document.title = "Interleaf | Shared Study";
      void import("./share/share-view").then(({ mountShareView }) => {
        mountShareView(root);
      });
    } else if (pathname === "/graph" || pathname === "/preview/graph") {
      document.title = "Interleaf | Graph View";
      void import("./extensions/graph-view").then(({ mountGraphView }) => {
        mountGraphView(root);
      });
    } else {
      root.innerHTML = "";
      void import("./App").then(({ App }) => {
        Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root)));
      });
    }
  });
  }
}
