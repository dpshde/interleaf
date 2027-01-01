import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { initFullInterleafWasm, initInterleafWasm } from "./core/wasm-bridge";
import { handleEarlyYouVersionHandoff } from "./core/youversion-import";
import { ensurePanelStyles } from "./panel-styles";
import "./styles.css";

function installPanelStylesPrewarm(): void {
  if (typeof window === "undefined") return;
  const trigger = (): void => {
    window.removeEventListener("pointerdown", trigger, true);
    window.removeEventListener("keydown", trigger, true);
    void ensurePanelStyles();
  };
  window.addEventListener("pointerdown", trigger, { capture: true, passive: true, once: true });
  window.addEventListener("keydown", trigger, { capture: true, passive: true, once: true });
}

const READER_TITLE = "Interleaf (.leaf) | Plain-Text Bible Study Format & Reader";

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

function recoverFromStaleChunkError(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
    if (Date.now() - last < 15_000) return false;
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Ignore restricted sessionStorage
  }
  const reload = () => window.location.reload();
  const clearAndReload = async () => {
    try {
      if (typeof caches !== "undefined") {
        const keys = await caches.keys();
        const paths = new Set(["/", "/index.html", "/landing", "/graph", "/s", window.location.pathname]);
        await Promise.all(
          keys.map((k) =>
            caches.open(k).then((c) => Promise.all([...paths].map((p) => c.delete(p).catch(() => false)))),
          ),
        );
      }
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration("/");
        await reg?.update().catch(() => undefined);
      }
    } finally {
      reload();
    }
  };
  void clearAndReload();
  return true;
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

async function loadChunkWithRecovery<T>(
  loader: () => Promise<T | undefined>,
  fallbackHost?: HTMLElement,
): Promise<T | null> {
  const attempt = async (): Promise<T> => {
    const mod = await loader();
    if (mod === undefined || mod === null) {
      throw new Error("Failed to fetch dynamically imported module (empty module)");
    }
    return mod;
  };
  try {
    return await attempt();
  } catch (firstErr) {
    // Retry once after a short pause to ride out brief CDN/edge asset propagation windows
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      await new Promise((r) => window.setTimeout(r, 400));
      try {
        return await attempt();
      } catch {
        // Fall through to stale-shell reload recovery
      }
    }
    if (recoverFromStaleChunkError()) {
      return null;
    }
    if (fallbackHost) {
      fallbackHost.innerHTML =
        '<div style="max-width:440px;margin:18vh auto;padding:24px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;text-align:center;color:#18181a">' +
        '<p style="margin:0 0 14px;font-size:15px;line-height:1.5">Interleaf was updated and could not load a script chunk.</p>' +
        '<button type="button" onclick="window.location.reload()" style="cursor:pointer;padding:8px 16px;border-radius:6px;border:1px solid #c33d29;background:#c33d29;color:#fdfcf9;font:600 13px/1.2 -apple-system,BlinkMacSystemFont,sans-serif">Reload</button>' +
        "</div>";
    }
    console.error("[interleaf] Chunk load failed after retry", firstErr);
    return null;
  }
}

if (typeof window !== "undefined") {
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
    void navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(() => {
        const conn = (navigator as { connection?: { saveData?: boolean } }).connection;
        if (conn?.saveData) return;
        let warmed = false;
        const warm = (): void => {
          if (warmed) return;
          warmed = true;
          window.removeEventListener("pointerdown", warm, true);
          window.removeEventListener("keydown", warm, true);
          window.removeEventListener("scroll", warm, true);
          void navigator.serviceWorker.ready
            .then((reg) => reg.active?.postMessage({ type: "interleaf:warm-offline" }))
            .catch(() => undefined);
        };
        window.addEventListener("pointerdown", warm, { capture: true, passive: true, once: true });
        window.addEventListener("keydown", warm, { capture: true, passive: true, once: true });
        window.addEventListener("scroll", warm, { capture: true, passive: true, once: true });
      })
      .catch(() => {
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
    .then(() => loadChunkWithRecovery(() => import("./App")))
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
      installPanelStylesPrewarm();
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
      let savedLandingScrollY = 0;
      document.documentElement.dataset.ilActiveView = "landing";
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
        void loadChunkWithRecovery(() => import("./App"), readerHost).then((mod) => {
          if (!mod?.App) return;
          Effect.runFork(Layer.launch(BrowserHost.mount(mod.App, {}, readerHost)));
        });
      };

      const showReader = (pushHistory: boolean): void => {
        if (activeView === "reader") return;
        savedLandingScrollY = window.scrollY;
        activeView = "reader";
        if (pushHistory) {
          try {
            window.history.pushState({ view: "reader" }, "", "/");
          } catch {
            // Ignore history restrictions
          }
        }
        landingHost.hidden = true;
        landingHost.inert = true;
        if (savedReaderTheme === "ink") {
          document.documentElement.classList.add("theme-ink");
        }
        readerHost.classList.remove("il-view-concealed");
        readerHost.inert = false;
        window.scrollTo({ top: 0, behavior: "instant" });
        document.documentElement.dataset.ilActiveView = "reader";
        void ensurePanelStyles();
        ensureReaderMounted();
        landingHandle?.pause();
        queueMicrotask(() => {
          if (activeView !== "reader") return;
          document.title = READER_TITLE;
          document.dispatchEvent(new CustomEvent("interleaf:reader-activated", { bubbles: true }));
        });
      };

      const showLanding = (): void => {
        if (activeView === "landing") return;
        activeView = "landing";
        document.documentElement.dataset.ilActiveView = "landing";
        readerHost.classList.add("il-view-concealed");
        readerHost.inert = true;
        document.documentElement.classList.remove("theme-ink");
        landingHost.hidden = false;
        landingHost.inert = false;
        window.scrollTo({ top: savedLandingScrollY, behavior: "instant" });
        landingHandle?.resume();
      };

      void loadChunkWithRecovery(
        () => Promise.all([import("./landing/landing.css"), import("./landing/landing-page")]),
        landingHost,
      ).then((mods) => {
        if (!mods?.[1]?.mountLandingPage) return;
        const { mountLandingPage } = mods[1];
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
      void loadChunkWithRecovery(() => import("./share/share-view"), root).then((mod) => {
        mod?.mountShareView?.(root);
      });
    } else if (pathname === "/graph" || pathname === "/preview/graph") {
      document.title = "Interleaf | Graph View";
      void ensurePanelStyles();
      void Promise.all([
        initFullInterleafWasm(),
        loadChunkWithRecovery(() => import("./extensions/graph-view"), root),
      ]).then(([, mod]) => {
        mod?.mountGraphView?.(root);
      });
    } else {
      installPanelStylesPrewarm();
      void loadChunkWithRecovery(() => import("./App"), root).then((mod) => {
        if (!mod?.App) return;
        // Yield a macrotask after App module evaluation so eval + initial DOM mount
        // never coalesce into a single blocking task on slower mobile CPUs.
        window.setTimeout(() => {
          root.innerHTML = "";
          Effect.runFork(Layer.launch(BrowserHost.mount(mod.App, {}, root)));
        }, 0);
      });
    }
  });
  }
}
