import { Effect, Queue, Stream } from "effect";
import { nextLoadedChapter, prevLoadedChapter } from "../demo-provider";
import {
  clampDockPos,
  clearActiveScrollTarget,
  type DockEdge,
  isProgrammaticScrollActive,
  isReaderViewActive,
  Msg,
} from "./def";

let lastScrollEdgeCheckMs = 0;
let lastInfiniteScrollY: number | null = null;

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
 * Resolves a continuous 0..1 normalized position along the target edge's free axis
 * (X for `bottom`/`top`, Y for `left`/`right`), landing pixel-accurately where released
 * with a gentle dead-center detent around 0.5.
 */
export function resolveDockPos(
  edge: DockEdge,
  centerX: number,
  centerY: number,
  vw: number,
  vh: number,
  dockSpanPx = 320,
  marginPx = 16,
): number {
  const isHorizontal = edge === "bottom" || edge === "top";
  const axisSize = Math.max(1, isHorizontal ? vw : vh);
  const coord = isHorizontal ? centerX : centerY;
  const endMargin = isHorizontal ? marginPx : marginPx + 2;
  const clampedSpan = Math.min(Math.max(40, dockSpanPx), Math.max(40, axisSize - marginPx - endMargin));
  const travel = Math.max(1, axisSize - marginPx - endMargin - clampedSpan);
  const raw = (coord - clampedSpan / 2 - marginPx) / travel;
  const clamped = clampDockPos(raw);
  if (Math.abs(clamped - 0.5) < 0.03) return 0.5;
  return Math.round(clamped * 1000) / 1000;
}

/**
 * 60fps pointer-drag gesture letting the reader drag `.float-dock` to any X/Y position along
 * any of the 4 screen edges (`bottom`, `top`, `left`, `right`). Flips orientation live toward
 * vertical on left/right edges, glides a quiet Uncut Washi drop-zone indicator smoothly under
 * the cursor, and commits `Msg.SetDockEdge({ edge, pos })` on release.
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
    let grabDx = 0;
    let grabDy = 0;
    let startHorizontal = true;
    let startEdge: DockEdge = "bottom";
    let dockEl: HTMLElement | null = null;
    let previewEdge: DockEdge = "bottom";
    let previewPos = 0.5;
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

    const cleanupVisuals = (committed?: { readonly edge: DockEdge; readonly pos: number }) => {
      if (dockEl) {
        if (committed) {
          // Commit final resting anchor synchronously BEFORE clearing inline drag styles
          // so the dock settles directly into place with zero snap-back or transform bounce.
          dockEl.dataset.dockEdge = committed.edge;
          dockEl.style.setProperty("--dock-pos", committed.pos.toFixed(4));
        } else {
          dockEl.dataset.dockEdge = startEdge;
        }
        dockEl.style.left = "";
        dockEl.style.top = "";
        dockEl.style.right = "";
        dockEl.style.bottom = "";
        dockEl.style.transform = "";
        // Flush layout while `.is-dragging-dock` (`transition: none !important`) is still active
        // so removing the class cannot trigger a post-drop transition bounce.
        void dockEl.offsetWidth;
        dockEl.classList.remove("is-dragging-dock");
      }
      document.body.classList.remove("is-dock-dragging");
      if (indicatorEl) {
        indicatorEl.classList.remove("is-visible");
        delete indicatorEl.dataset.edge;
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (!isReaderViewActive()) return;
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
      const rect = dock.getBoundingClientRect();
      grabDx = ev.clientX - (rect.left + rect.width / 2);
      grabDy = ev.clientY - (rect.top + rect.height / 2);
      const curEdge = dock.dataset.dockEdge;
      previewEdge =
        curEdge === "top" || curEdge === "left" || curEdge === "right" || curEdge === "bottom"
          ? curEdge
          : "bottom";
      startEdge = previewEdge;
      startHorizontal = previewEdge === "bottom" || previewEdge === "top";
      previewPos = clampDockPos(parseFloat(dock.style.getPropertyValue("--dock-pos")));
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
      const nextHorizontal = edge === "bottom" || edge === "top";
      const sameOrientation = nextHorizontal === startHorizontal;
      const rawCenterX = sameOrientation ? ev.clientX - grabDx : ev.clientX;
      const rawCenterY = sameOrientation ? ev.clientY - grabDy : ev.clientY;

      dockEl.dataset.dockEdge = edge;
      const dockW = Math.max(40, dockEl.offsetWidth);
      const dockH = Math.max(40, dockEl.offsetHeight);
      const halfW = dockW / 2;
      const halfH = dockH / 2;
      const minCx = Math.min(vw / 2, halfW + 16);
      const maxCx = Math.max(vw / 2, vw - halfW - 16);
      const minCy = Math.min(vh / 2, halfH + 16);
      const maxCy = Math.max(vh / 2, vh - halfH - 18);
      const cx = Math.max(minCx, Math.min(maxCx, rawCenterX));
      const cy = Math.max(minCy, Math.min(maxCy, rawCenterY));

      dockEl.style.left = `${cx}px`;
      dockEl.style.top = `${cy}px`;
      dockEl.style.right = "auto";
      dockEl.style.bottom = "auto";
      dockEl.style.transform = "translate(-50%, -50%)";

      const span = nextHorizontal ? dockW : dockH;
      const pos = resolveDockPos(edge, cx, cy, vw, vh, span);
      previewEdge = edge;
      previewPos = pos;

      const ind = ensureIndicator();
      ind.dataset.edge = edge;
      ind.style.setProperty("--dock-pos", pos.toFixed(4));
      ind.style.width = `${Math.round(dockW)}px`;
      ind.style.height = `${Math.round(dockH)}px`;
      ind.classList.add("is-visible");
    };

    const finishDrag = (commit: boolean, ev: PointerEvent) => {
      if (!tracking || ev.pointerId !== pointerId) return;
      const wasDragging = dragging;
      const targetEdge = previewEdge;
      const targetPos = previewPos;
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
      if (wasDragging) {
        cleanupVisuals(commit ? { edge: targetEdge, pos: targetPos } : undefined);
        suppressClickUntil = performance.now() + 140;
        if (commit) {
          Queue.offerUnsafe(queue, Msg.SetDockEdge({ edge: targetEdge, pos: targetPos }));
        }
      }
      dockEl = null;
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
  lastInfiniteScrollY = null;
  if (withGrace && typeof performance !== "undefined") {
    lastChapterRevealAtMs = performance.now();
  }
}

export function checkScrollPosition(
  currentChapter: string,
  visibleChapters: readonly string[],
  pillHidden: boolean,
  panelOpen: boolean,
): Msg | undefined {
  if (typeof window === "undefined" || typeof document === "undefined" || !isReaderViewActive()) {
    return undefined;
  }
  // Park Reader scroll tracking while full-page Raw mode is active.
  if (document.querySelector(".page.is-raw-mode")) {
    return undefined;
  }

  const y = Math.max(0, window.scrollY);
  if (isProgrammaticScrollActive()) {
    lastPillScrollY = y;
    lastInfiniteScrollY = y;
    return undefined;
  }
  clearActiveScrollTarget();

  const prevScrollY = lastInfiniteScrollY;
  const scrollDy = prevScrollY !== null ? y - prevScrollY : 0;
  lastInfiniteScrollY = y;

  const sections = document.querySelectorAll<HTMLElement>(".chapter-section[data-chapter]");
  let active = currentChapter;
  for (const el of sections) {
    const rect = el.getBoundingClientRect();
    if (rect.top <= window.innerHeight * 0.25 && rect.bottom > 60) {
      active = el.dataset.chapter ?? active;
    }
  }

  const now = performance.now();
  const docHeight = document.documentElement.scrollHeight;
  const remaining = docHeight - (y + window.innerHeight);
  const firstVisible = visibleChapters[0];
  const lastVisible = visibleChapters[visibleChapters.length - 1];
  const hasPrev = Boolean(firstVisible && prevLoadedChapter(firstVisible));
  const hasNext = Boolean(lastVisible && nextLoadedChapter(lastVisible));

  let nextPillHidden = pillHidden;
  if (panelOpen) {
    nextPillHidden = false;
    pillScrollAccum = 0;
  } else if (active !== currentChapter) {
    // Crossing into the next or previous chapter reveals the pill cleanly.
    nextPillHidden = false;
    pillScrollAccum = 0;
    lastChapterRevealAtMs = now;
  } else if ((y <= 24 && !hasPrev) || (remaining < 48 && !hasNext)) {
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

  let edge: "prev" | "next" | undefined;
  if (now - lastScrollEdgeCheckMs >= 140) {
    if (hasPrev && scrollDy < 0 && y > 0 && y < 700) {
      lastScrollEdgeCheckMs = now;
      edge = "prev";
    } else if (hasNext && remaining < 900 && (scrollDy > 0 || remaining < 450)) {
      lastScrollEdgeCheckMs = now;
      edge = "next";
    }
  }

  if (active !== currentChapter || nextPillHidden !== pillHidden) {
    return Msg.ScrollViewportChanged({
      chapter: active,
      pillHidden: nextPillHidden,
      ...(edge ? { edge } : {}),
    });
  }

  if (edge === "prev") return Msg.PrependPrevChapter();
  if (edge === "next") return Msg.AppendNextChapter();
  return undefined;
}
