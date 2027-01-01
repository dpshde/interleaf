import { initFullInterleafWasm } from "../core/wasm-bridge";
import "./landing.css";

const READER_TITLE = "Interleaf (.leaf) | Plain-Text Bible Study Format & Reader";

interface LandingHandle {
  readonly pause: () => void;
  readonly resume: () => void;
}

interface ReaderHandoffApi {
  readonly ready: Promise<void>;
  readonly isReady: () => boolean;
  readonly mount: (host: HTMLElement) => Promise<void>;
}

interface LandingWindow extends Window {
  __INTERLEAF_DOCS_SHELL__?: boolean;
  __INTERLEAF_READER_HANDOFF__?: ReaderHandoffApi;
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

function registerPwaServiceWorker(): void {
  if (typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") return;
  const register = () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Ignore restricted or private browsing contexts
    });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount container");
}

let landingHost = document.getElementById("il-landing-host");
if (!landingHost) {
  landingHost = document.createElement("div");
  landingHost.id = "il-landing-host";
  root.appendChild(landingHost);
}

const readerHost = document.createElement("div");
readerHost.id = "il-reader-host";
readerHost.className = "il-view-concealed";
readerHost.inert = true;
root.appendChild(readerHost);

let activeView: "landing" | "reader" = "landing";
let savedLandingScrollY = 0;
document.documentElement.dataset.ilActiveView = "landing";

let landingHandle: LandingHandle | null = null;
let hydratePromise: Promise<LandingHandle> | null = null;
let readerCssLink: HTMLLinkElement | null = null;
let readerWarmPromise: Promise<ReaderHandoffApi | null> | null = null;

function setLandingStylesDisabled(disabled: boolean): void {
  const inlineStyle = document.getElementById("il-landing-css") as HTMLStyleElement | null;
  if (inlineStyle) inlineStyle.disabled = disabled;
  for (const sheet of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
    if (sheet.hasAttribute("data-il-reader-css")) continue;
    sheet.disabled = disabled;
  }
}

function warmReader(): Promise<ReaderHandoffApi | null> {
  if (readerWarmPromise) return readerWarmPromise;
  const win = window as LandingWindow;
  if (win.__INTERLEAF_READER_HANDOFF__) {
    readerWarmPromise = win.__INTERLEAF_READER_HANDOFF__.ready.then(() => win.__INTERLEAF_READER_HANDOFF__ ?? null);
    return readerWarmPromise;
  }
  readerWarmPromise = fetch("/", { credentials: "same-origin", headers: { Accept: "text/html" } })
    .then((r) => (r.ok ? r.text() : ""))
    .then((html) => {
      if (!html) return null;
      const cssMatch = /<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/i.exec(html);
      if (cssMatch && !readerCssLink) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = cssMatch[1];
        link.media = activeView === "reader" ? "all" : "not all";
        link.setAttribute("data-il-reader-css", "true");
        document.head.appendChild(link);
        readerCssLink = link;
      }
      const jsMatch =
        /<script[^>]+type="module"[^>]+src="([^"]+)"/i.exec(html) ||
        /<script[^>]+src="([^"]+)"[^>]+type="module"/i.exec(html);
      if (!jsMatch) return null;
      win.__INTERLEAF_DOCS_SHELL__ = true;
      return import(/* @vite-ignore */ jsMatch[1]).then(() => {
        const api = win.__INTERLEAF_READER_HANDOFF__;
        if (!api) return null;
        return api.ready.then(() => api.mount(readerHost).then(() => api));
      });
    })
    .catch(() => null);
  return readerWarmPromise;
}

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
  landingHost!.hidden = true;
  landingHost!.inert = true;
  if (readSavedReaderTheme() === "ink") {
    document.documentElement.classList.add("theme-ink");
  }
  setLandingStylesDisabled(true);
  if (readerCssLink) readerCssLink.media = "all";
  readerHost.classList.remove("il-view-concealed");
  readerHost.inert = false;
  window.scrollTo({ top: 0, behavior: "instant" });
  document.documentElement.dataset.ilActiveView = "reader";
  landingHandle?.pause();

  const warmP = warmReader();
  const win = window as LandingWindow;
  if (win.__INTERLEAF_READER_HANDOFF__?.isReady()) {
    void win.__INTERLEAF_READER_HANDOFF__.mount(readerHost);
  } else {
    void warmP.then((api) => {
      if (activeView !== "reader") return;
      if (readerCssLink) readerCssLink.media = "all";
      if (!api) {
        window.location.href = "/";
        return;
      }
      void api.mount(readerHost);
    });
  }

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
  if (readerCssLink) readerCssLink.media = "not all";
  setLandingStylesDisabled(false);
  document.documentElement.classList.remove("theme-ink");
  landingHost!.hidden = false;
  landingHost!.inert = false;
  window.scrollTo({ top: savedLandingScrollY, behavior: "instant" });
  landingHandle?.resume();
};

function ensureLandingHydrated(): Promise<LandingHandle> {
  if (hydratePromise) return hydratePromise;
  // Initialize full Rust WASM (includes live importer/exporter converter & book catalog).
  hydratePromise = initFullInterleafWasm()
    .then(() => import("./landing-page"))
    .then(({ mountLandingPage }) => {
      const handle = mountLandingPage(landingHost!, {
        onOpenReader: () => showReader(true),
        isActive: () => activeView === "landing",
      });
      landingHandle = handle;

      // Registered after landing's window keydown listener and before Reader mounts so
      // hidden Reader shortcuts never fire while the visitor is on /landing.
      window.addEventListener("keydown", (ev) => {
        if (activeView === "landing") {
          ev.stopImmediatePropagation();
        }
      });

      return handle;
    });
  return hydratePromise;
}

// Keep landing light while the concealed Reader pre-mounts in the background
new MutationObserver(() => {
  if (activeView === "landing" && document.documentElement.classList.contains("theme-ink")) {
    document.documentElement.classList.remove("theme-ink");
  }
}).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

// Pre-hydration fast-path: intercept Open Reader immediately and replay early clicks once hydrated
landingHost.addEventListener("click", (ev) => {
  if (landingHandle) return;
  const target = ev.target as HTMLElement | null;
  if (!target) return;

  const readerLink = target.closest<HTMLAnchorElement>('a[href="/"]');
  if (
    readerLink &&
    ev.button === 0 &&
    !ev.metaKey &&
    !ev.ctrlKey &&
    !ev.shiftKey &&
    !ev.altKey
  ) {
    ev.preventDefault();
    showReader(true);
    return;
  }

  const interactive = target.closest<HTMLElement>(
    "[data-fold-index], [data-run-recipe], [data-action], [data-res-ref], [data-anatomy-id], [data-select-recipe], [data-import-sample], [data-export-mode]",
  );
  if (interactive) {
    ev.preventDefault();
    void ensureLandingHydrated().then(() => {
      interactive.click();
    });
  }
});

// Warm Reader immediately on hover/focus/touch of any Open Reader link
landingHost.addEventListener(
  "pointerenter",
  (ev) => {
    if ((ev.target as HTMLElement | null)?.closest?.('a[href="/"]')) {
      void warmReader();
    }
  },
  true,
);
landingHost.addEventListener(
  "focusin",
  (ev) => {
    if ((ev.target as HTMLElement | null)?.closest?.('a[href="/"]')) {
      void warmReader();
    }
  },
  true,
);

// Trigger hydration immediately if the user interacts before idle fires
landingHost.addEventListener("pointerdown", () => void ensureLandingHydrated(), { once: true, capture: true, passive: true });
landingHost.addEventListener("wheel", () => void ensureLandingHydrated(), { once: true, capture: true, passive: true });
landingHost.addEventListener("focusin", () => void ensureLandingHydrated(), { once: true, capture: true });

window.addEventListener("popstate", () => {
  const nextPath = window.location.pathname.replace(/\/+$/, "") || "/";
  if (nextPath === "/landing") {
    showLanding();
  } else {
    showReader(false);
  }
});

// Defer WASM + landing hydration + concealed Reader pre-warm until after initial fonts & paint settle
// so 100% of first-100ms network bandwidth goes exclusively to hero fonts & texture plates.
const startBackgroundWarmup = (): void => {
  void ensureLandingHydrated().then(() => {
    const scheduleIdle =
      typeof window.requestIdleCallback === "function"
        ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 1200 })
        : (cb: () => void) => window.setTimeout(cb, 400);
    scheduleIdle(() => {
      void warmReader();
    });
  });
};

const afterPaintAndFonts = (): void => {
  const fontsReady = document.fonts?.ready ?? Promise.resolve();
  void fontsReady.then(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(startBackgroundWarmup, 0);
    });
  });
};

// Immediately hydrate if returning from an OAuth callback (route.bible or YouVersion)
if (window.location.search.length > 1) {
  void ensureLandingHydrated();
} else if (document.readyState === "complete") {
  afterPaintAndFonts();
} else {
  window.addEventListener("load", afterPaintAndFonts, { once: true });
}

registerPwaServiceWorker();
