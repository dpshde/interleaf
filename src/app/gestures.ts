import { Effect, Queue, Stream } from "effect";
import { type DockEdge, Msg } from "./def";

let lastScrollAppendCheckMs = 0;

/**
 * Pull-to-load previous chapter gesture (mobile pull-to-refresh + desktop top-edge wheel overscroll).
 * Animates `.prev-chapter-wrap` and `.book-main` via CSS variables at 60fps without VDOM churn,
 * and emits `Msg.PrependPrevChapter()` once released past threshold.
 */
export const pullPrevChapterStream: Stream.Stream<Msg> = Stream.callback<Msg>(
  Effect.fnUntraced(function* (queue) {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const PULL_READY_PX = 40;
    const PULL_MAX_PX = 68;
    const WHEEL_TRIGGER_PX = 150;
    const COOLDOWN_MS = 750;

    let touchActive = false;
    let pulling = false;
    let ready = false;
    let startY = 0;
    let startX = 0;
    let wheelAccum = 0;
    let wheelTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTriggerMs = 0;

    const isInsideOverlayOrScrollable = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          ".omni-backdrop, .omni-modal, .script-drawer, .raw-main, .float-dock, .popover-card, .passage-modal-backdrop, .passage-modal, .selection-dock, .share-backdrop, .share-modal, .engrave-backdrop, .engrave-modal, input, textarea, select",
        ),
      );
    };

    const setPullVisual = (pullPx: number, state: "idle" | "pulling" | "ready", dragging: boolean) => {
      const wrap = document.querySelector<HTMLElement>(".prev-chapter-wrap");
      const main = document.querySelector<HTMLElement>(".book-main");
      if (wrap) {
        wrap.dataset.pullState = state;
        wrap.style.setProperty("--pull-y", `${pullPx.toFixed(1)}px`);
      }
      if (main) {
        main.classList.toggle("is-pulling", dragging);
        main.style.setProperty("--reader-pull", `${(pullPx * 0.45).toFixed(1)}px`);
      }
    };

    const resetVisual = () => {
      pulling = false;
      ready = false;
      setPullVisual(0, "idle", false);
    };

    const triggerPrev = () => {
      const now = performance.now();
      if (now - lastTriggerMs < COOLDOWN_MS) return;
      lastTriggerMs = now;
      Queue.offerUnsafe(queue, Msg.PrependPrevChapter());
    };

    const onTouchStart = (e: TouchEvent) => {
      if (document.documentElement.dataset.ilActiveView === "docs") return;
      if (e.touches.length !== 1) return;
      if (window.scrollY > 2) return;
      if (isInsideOverlayOrScrollable(e.target)) return;
      touchActive = true;
      pulling = false;
      ready = false;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!touchActive || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (!pulling) {
        if (dy <= 4 || dx > dy || window.scrollY > 2) {
          if (dy < -4 || dx > 12) touchActive = false;
          return;
        }
        if (dy > 8) pulling = true;
        else return;
      }
      if (dy <= 0) {
        setPullVisual(0, "idle", true);
        ready = false;
        return;
      }
      if (e.cancelable) e.preventDefault();
      const pull = Math.min(PULL_MAX_PX, Math.pow(dy, 0.84) * 1.45);
      const nextReady = pull >= PULL_READY_PX;
      if (nextReady && !ready && typeof navigator !== "undefined" && "vibrate" in navigator) {
        try {
          navigator.vibrate(10);
        } catch {
          // Ignore unsupported haptic calls
        }
      }
      ready = nextReady;
      setPullVisual(pull, ready ? "ready" : "pulling", true);
    };

    const onTouchEnd = () => {
      if (!touchActive) return;
      const shouldFire = pulling && ready;
      touchActive = false;
      resetVisual();
      if (shouldFire) triggerPrev();
    };

    const onTouchCancel = () => {
      if (!touchActive) return;
      touchActive = false;
      resetVisual();
    };

    const onWheel = (e: WheelEvent) => {
      if (document.documentElement.dataset.ilActiveView === "docs") return;
      if (e.ctrlKey || e.metaKey) return;
      if (window.scrollY > 1 || e.deltaY >= 0) {
        if (wheelAccum > 0) {
          wheelAccum = 0;
          if (wheelTimer !== null) {
            clearTimeout(wheelTimer);
            wheelTimer = null;
          }
          resetVisual();
        }
        return;
      }
      if (isInsideOverlayOrScrollable(e.target)) return;
      const now = performance.now();
      if (now - lastTriggerMs < COOLDOWN_MS) return;

      wheelAccum = Math.min(WHEEL_TRIGGER_PX * 1.2, wheelAccum + Math.min(48, -e.deltaY));
      const ratio = Math.min(1, wheelAccum / WHEEL_TRIGGER_PX);
      const pull = ratio * PULL_READY_PX;
      setPullVisual(pull, ratio >= 1 ? "ready" : "pulling", false);

      if (wheelTimer !== null) clearTimeout(wheelTimer);
      if (wheelAccum >= WHEEL_TRIGGER_PX) {
        wheelAccum = 0;
        resetVisual();
        triggerPrev();
        return;
      }
      wheelTimer = setTimeout(() => {
        wheelAccum = 0;
        wheelTimer = null;
        resetVisual();
      }, 240);
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        window.addEventListener("touchstart", onTouchStart, { passive: true });
        window.addEventListener("touchmove", onTouchMove, { passive: false });
        window.addEventListener("touchend", onTouchEnd, { passive: true });
        window.addEventListener("touchcancel", onTouchCancel, { passive: true });
        window.addEventListener("wheel", onWheel, { passive: true });
      }),
      () =>
        Effect.sync(() => {
          window.removeEventListener("touchstart", onTouchStart);
          window.removeEventListener("touchmove", onTouchMove);
          window.removeEventListener("touchend", onTouchEnd);
          window.removeEventListener("touchcancel", onTouchCancel);
          window.removeEventListener("wheel", onWheel);
          if (wheelTimer !== null) clearTimeout(wheelTimer);
          resetVisual();
        }),
    );
  }),
);
export function resolveNearestDockEdge(clientX: number, clientY: number, vw: number, vh: number): DockEdge {
  const safeW = Math.max(1, vw);
  const safeH = Math.max(1, vh);
  const x = Math.max(0, Math.min(safeW, clientX));
  const y = Math.max(0, Math.min(safeH, clientY));
  const scores: ReadonlyArray<readonly [DockEdge, number]> = [
    ["bottom", (safeH - y) / safeH],
    ["top", y / safeH],
    ["left", x / safeW],
    ["right", (safeW - x) / safeW],
  ];
  let best = scores[0];
  for (let i = 1; i < scores.length; i++) {
    if (scores[i][1] < best[1]) best = scores[i];
  }
  return best[0];
}

/**
 * 60fps pointer-drag gesture letting the reader drag `.float-dock` to any of the 4 screen edges
 * (`bottom`, `top`, `left`, `right`). Flips orientation live toward vertical on left/right edges,
 * displays a quiet Uncut Washi drop-zone indicator, and commits `Msg.SetDockEdge` on release.
 */
export const dockEdgeDragStream: Stream.Stream<Msg> = Stream.callback<Msg>(
  Effect.fnUntraced(function* (queue) {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const DRAG_THRESHOLD_PX = 8;
    let tracking = false;
    let dragging = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let dockEl: HTMLElement | null = null;
    let previewEdge: DockEdge = "bottom";
    let suppressClickUntil = 0;
    let indicatorEl: HTMLDivElement | null = null;

    const ensureIndicator = (): HTMLDivElement => {
      if (indicatorEl && indicatorEl.isConnected) return indicatorEl;
      const el = document.createElement("div");
      el.className = "dock-snap-indicator";
      el.setAttribute("aria-hidden", "true");
      document.body.appendChild(el);
      indicatorEl = el;
      return el;
    };

    const cleanupVisuals = () => {
      if (dockEl) {
        dockEl.classList.remove("is-dragging-dock");
        dockEl.style.left = "";
        dockEl.style.top = "";
        dockEl.style.right = "";
        dockEl.style.bottom = "";
        dockEl.style.transform = "";
        delete dockEl.dataset.dragPreviewEdge;
      }
      document.body.classList.remove("is-dock-dragging");
      if (indicatorEl) {
        indicatorEl.classList.remove("is-visible");
        delete indicatorEl.dataset.edge;
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      const target = ev.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".popover-card")) return;
      const dock = target.closest<HTMLElement>(".float-dock");
      if (!dock || dock.classList.contains("has-popover")) return;

      tracking = true;
      dragging = false;
      pointerId = ev.pointerId;
      startX = ev.clientX;
      startY = ev.clientY;
      dockEl = dock;
      const curEdge = dock.dataset.dockEdge;
      previewEdge =
        curEdge === "top" || curEdge === "left" || curEdge === "right" || curEdge === "bottom"
          ? curEdge
          : "bottom";
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!tracking || ev.pointerId !== pointerId || !dockEl) return;
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!dragging) {
        if (dist < DRAG_THRESHOLD_PX) return;
        dragging = true;
        dockEl.classList.add("is-dragging-dock");
        document.body.classList.add("is-dock-dragging");
        try {
          dockEl.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic or detached pointer capture errors
        }
      }
      if (ev.cancelable) ev.preventDefault();

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const edge = resolveNearestDockEdge(ev.clientX, ev.clientY, vw, vh);
      previewEdge = edge;

      const cx = Math.max(28, Math.min(vw - 28, ev.clientX));
      const cy = Math.max(28, Math.min(vh - 28, ev.clientY));
      dockEl.style.left = `${cx}px`;
      dockEl.style.top = `${cy}px`;
      dockEl.style.right = "auto";
      dockEl.style.bottom = "auto";
      dockEl.style.transform = "translate(-50%, -50%) scale(1.03)";
      dockEl.dataset.dragPreviewEdge = edge;

      const ind = ensureIndicator();
      ind.dataset.edge = edge;
      ind.classList.add("is-visible");
    };

    const finishDrag = (commit: boolean, ev: PointerEvent) => {
      if (!tracking || ev.pointerId !== pointerId) return;
      const wasDragging = dragging;
      const targetEdge = previewEdge;
      const activeDock = dockEl;
      tracking = false;
      dragging = false;
      pointerId = -1;
      if (activeDock) {
        try {
          if (activeDock.hasPointerCapture(ev.pointerId)) {
            activeDock.releasePointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore release errors
        }
      }
      cleanupVisuals();
      dockEl = null;

      if (wasDragging) {
        suppressClickUntil = performance.now() + 140;
        if (commit) {
          Queue.offerUnsafe(queue, Msg.SetDockEdge({ edge: targetEdge }));
        }
      }
    };

    const onPointerUp = (ev: PointerEvent) => finishDrag(true, ev);
    const onPointerCancel = (ev: PointerEvent) => finishDrag(false, ev);

    const onClickCapture = (ev: MouseEvent) => {
      if (performance.now() <= suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        window.addEventListener("pointerdown", onPointerDown, { passive: true });
        window.addEventListener("pointermove", onPointerMove, { passive: false });
        window.addEventListener("pointerup", onPointerUp, { passive: true });
        window.addEventListener("pointercancel", onPointerCancel, { passive: true });
        window.addEventListener("click", onClickCapture, true);
      }),
      () =>
        Effect.sync(() => {
          window.removeEventListener("pointerdown", onPointerDown);
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerCancel);
          window.removeEventListener("click", onClickCapture, true);
          cleanupVisuals();
          indicatorEl?.remove();
          indicatorEl = null;
        }),
    );
  }),
);

let lastPillScrollY: number | null = null;
let pillScrollAccum = 0;
let lastChapterRevealAtMs = 0;

export function resetPillScrollState(withGrace = false): void {
  lastPillScrollY = null;
  pillScrollAccum = 0;
  if (withGrace && typeof performance !== "undefined") {
    lastChapterRevealAtMs = performance.now();
  }
}

export function checkScrollPosition(
  currentChapter: string,
  navElevated: boolean,
  navShowTitle: boolean,
  pillHidden: boolean,
  panelOpen: boolean,
): Msg | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;
  // Park Reader scroll tracking while full-page Raw mode is active.
  if (document.querySelector(".page.is-raw-mode")) {
    return undefined;
  }

  const y = Math.max(0, window.scrollY);
  const elevated = y > 6;
  const sections = document.querySelectorAll<HTMLElement>(".chapter-section[data-chapter]");
  let active = currentChapter;
  let activeSectionEl: HTMLElement | null = null;
  for (const el of sections) {
    const rect = el.getBoundingClientRect();
    if (rect.top <= window.innerHeight * 0.25 && rect.bottom > 60) {
      active = el.dataset.chapter ?? active;
      activeSectionEl = el;
    } else if (!activeSectionEl && el.dataset.chapter === active) {
      activeSectionEl = el;
    }
  }
  if (!activeSectionEl) {
    for (const el of sections) {
      if (el.dataset.chapter === active) {
        activeSectionEl = el;
        break;
      }
    }
  }

  const activeHeading = activeSectionEl?.querySelector<HTMLElement>(".chapter-heading");
  const showTitle = activeHeading
    ? (() => {
        const hRect = activeHeading.getBoundingClientRect();
        return hRect.bottom <= 20 || hRect.top >= window.innerHeight;
      })()
    : elevated;

  const now = performance.now();
  const docHeight = document.documentElement.scrollHeight;
  const remaining = docHeight - (y + window.innerHeight);

  let nextPillHidden = pillHidden;
  if (panelOpen) {
    nextPillHidden = false;
    pillScrollAccum = 0;
  } else if (active !== currentChapter) {
    // Crossing / snapping into the next (or previous) chapter reveals the pill cleanly.
    nextPillHidden = false;
    pillScrollAccum = 0;
    lastChapterRevealAtMs = now;
  } else if (y <= 24 || (remaining < 48 && !document.querySelector(".scroll-sentinel"))) {
    nextPillHidden = false;
    pillScrollAccum = 0;
  } else if (lastPillScrollY !== null) {
    const dy = y - lastPillScrollY;
    if (Math.abs(dy) >= 1) {
      if (dy > 0) {
        if (pillScrollAccum < 0) pillScrollAccum = 0;
        if (now - lastChapterRevealAtMs > 650) {
          pillScrollAccum += dy;
          if (pillScrollAccum >= 24 && y > 48) {
            nextPillHidden = true;
          }
        }
      } else if (y + window.innerHeight <= docHeight + 2) {
        if (pillScrollAccum > 0) pillScrollAccum = 0;
        pillScrollAccum += dy;
        if (pillScrollAccum <= -10) {
          nextPillHidden = false;
        }
      }
    }
  }
  lastPillScrollY = y;

  if (
    active !== currentChapter ||
    elevated !== navElevated ||
    showTitle !== navShowTitle ||
    nextPillHidden !== pillHidden
  ) {
    return Msg.ScrollViewportChanged({
      chapter: active,
      elevated,
      showTitle,
      pillHidden: nextPillHidden,
    });
  }

  if (now - lastScrollAppendCheckMs < 120) return undefined;
  lastScrollAppendCheckMs = now;

  if (remaining < 600) {
    return Msg.AppendNextChapter();
  }
  return undefined;
}
