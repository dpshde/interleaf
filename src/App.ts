import { Effect, Queue, Stream } from "effect";
import { Command, Subscription, type View } from "effect/ui";
import { Html, HtmlCommand, HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
import {
  type AccountEvent,
  AnimatePrevChapter,
  BuildShareLink,
  CopyToClipboard,
  HydrateVault,
  LoadFontStyle,
  LoadFullBsb,
  LoadKjv,
  LoadRouteBibleSuggestions,
  LoadSearchPack,
  LoadSkillMd,
  LoadStudyTools,
  loadSavedWorkspace,
  NavigateToUrl,
  normalizeSavedOrderMode,
  OpenUrlInNewTab,
  OrderWithWasm,
} from "./storage";
import {
  applyShortcutOverride,
  eventToShortcutCombo,
  formatShortcutCombo,
  parseShortcutCombo,
  resolveShortcutCombo,
  SHORTCUT_CATEGORIES,
  SHORTCUT_COMMANDS,
  type ShortcutId,
} from "./core/shortcuts";
import { formatActorDisplay } from "./core/actor-display";
import { makeBlankLeafSource } from "./core/github-sync";
import { orderDocument } from "./core/workspace";
import { isWasmReady } from "./core/wasm-bridge";
import { sanitizeStudyCommits } from "./core/workspace";
import { PRESETS } from "./core/presets";
import { defaultShareTitle, type ShareScopeKind } from "./core/share";
import {
  BOOK_BY_CODE,
  chapterDisplayTitle,
  displayVerseNumber,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  type Translation,
  type VerseEntry,
} from "./core/bible";
import {
  demoStudyProvider,
  getChapterNoteStarters,
  isChapterHydrated,
  isFullBsbLoaded,
  isKjvLoaded,
  isSearchPackLoaded,
  isSuggestionsLoaded,
  layoutForChapter,
  LOADED_CHAPTER_SET,
  LOADED_CHAPTERS,
  nextLoadedChapter,
  prevLoadedChapter,
  STRONGS_BY_CODE,
  VERSE_BY_REF,
} from "./demo-provider";
import {
  type MarkArtifact,
  type MarkStyle,
  type NoteArtifact,
  parseDocument,
  type ReadArtifact,
} from "./core/parser";
import { isUnverifiedAi, STRONGS_WORD_PATTERNS } from "./core/omnibox-clauses";
import { getStudyTools } from "./study-tools-loader";
import {
  activeHumanActor,
  activeSelection,
  type AppCmd,
  AppDef,
  type AppHandlerMap,
  type AppStep,
  type AppUpdate,
  blankStudyAuthorSlug,
  bookOpenIcon,
  buildJumpToRefTransition,
  consumeRawEscape,
  currentNavOrigin,
  type DockEdge,
  getDerivedWorkspace,
  I,
  icon,
  initialPreset,
  initialStreamFor,
  interleafBrandIcon,
  layersSignature,
  loadBooksForChapters,
  type Model,
  Msg,
  OmniInputRef,
  type Panel,
  pushNavBackStack,
  persistCmd,
  persistSourceCmds,
  pushOmniHistory,
  ReaderTopRef,
  renderNoteInlineSegments,
  resetRawEscape,
  resolveLoadedChapterForRef,
  sanitizeAuthorSlug,
  scheduleWarmSearchIndexes,
  ScriptEditorRef,
  updateHumanHeaderActor,
  VerseRef,
} from "./app/def";
import { makeOmniboxHandlers, renderOmniboxModal } from "./app/omnibox";
import { passageModalHandlers, renderPassageModal } from "./app/passage-modal";
import {
  computeScriptDrawerState,
  renderRawTopPill,
  renderRawWorkspace,
  renderScriptDrawer,
  scriptDrawerHandlers,
} from "./app/script-drawer";
import { renderSyncHistoryTab, syncHandlers } from "./app/sync";
import { engraverHandlers, openEngraverStep, renderEngraverModal } from "./app/engraver-modal";
import { loadSavedEngraveOptions } from "./engrave/model";
import "./engrave/engraver.css";

const CHAPTERS_BY_BOOK: ReadonlyArray<{
  readonly code: string;
  readonly name: string;
  readonly testament: "OT" | "NT" | "DC";
  readonly chapters: readonly { readonly ref: string; readonly num: number }[];
}> = (() => {
  const map = new Map<string, Array<{ ref: string; num: number }>>();
  for (const ch of LOADED_CHAPTERS) {
    const [code, numStr] = ch.split(".");
    const list = map.get(code) ?? [];
    list.push({ ref: ch, num: Number(numStr) });
    map.set(code, list);
  }
  return Array.from(map.entries()).map(([code, chapters]) => ({
    code,
    name: BOOK_BY_CODE.get(code)?.name ?? code,
    testament: BOOK_BY_CODE.get(code)?.testament ?? "OT",
    chapters,
  }));
})();

const CHAPTERS_BY_BOOK_MAP = new Map(CHAPTERS_BY_BOOK.map((b) => [b.code, b]));
const OT_BOOKS = CHAPTERS_BY_BOOK.filter((b) => b.testament === "OT");
const NT_BOOKS = CHAPTERS_BY_BOOK.filter((b) => b.testament === "NT");

let lastScrollAppendCheckMs = 0;

/**
 * Pull-to-load previous chapter gesture (mobile pull-to-refresh + desktop top-edge wheel overscroll).
 * Animates `.prev-chapter-wrap` and `.book-main` via CSS variables at 60fps without VDOM churn,
 * and emits `Msg.PrependPrevChapter()` once released past threshold.
 */
const pullPrevChapterStream: Stream.Stream<Msg> = Stream.callback<Msg>(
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
const dockEdgeDragStream: Stream.Stream<Msg> = Stream.callback<Msg>(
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

function resetPillScrollState(withGrace = false): void {
  lastPillScrollY = null;
  pillScrollAccum = 0;
  if (withGrace && typeof performance !== "undefined") {
    lastChapterRevealAtMs = performance.now();
  }
}

function checkScrollPosition(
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

function parseUrlTranslationParam(params: URLSearchParams): Translation | null {
  const raw = (params.get("v") ?? params.get("tr") ?? "").trim().toUpperCase();
  if (raw === "BSB" || raw === "KJV") return raw;
  return null;
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
  readonly style: MarkStyle;
  readonly title?: string;
}

function quoteMatchesAnyVerseInRange(mark: MarkArtifact, translation: Translation): boolean {
  if (!mark.quote) return true;
  const q = mark.quote.toLowerCase();
  return expandRefToVerses(mark.ref).some((vr) =>
    (VERSE_BY_REF.get(vr)?.text[translation] ?? "").toLowerCase().includes(q),
  );
}

/**
 * Renders pure flowing inline text with real paper-book highlighting (`box-decoration-break: clone`),
 * NEVER full-width verse boxes.
 */
function renderInlineVerseText(
  h: Html.H<Msg>,
  verse: VerseEntry,
  translation: Translation,
  staticMarks: readonly MarkArtifact[],
  ruleMarks: readonly MarkArtifact[],
) {
  const fullText = verse.text[translation];
  const wholeVerseMark = staticMarks.find((m) => m.quote === null);
  const spans: TextSpan[] = [];
  let translationFallbackMark: MarkArtifact | null = null;

  for (const m of staticMarks) {
    if (!m.quote) continue;
    const idx = fullText.toLowerCase().indexOf(m.quote.toLowerCase());
    if (idx !== -1) {
      spans.push({ start: idx, end: idx + m.quote.length, style: m.style });
    } else if (!quoteMatchesAnyVerseInRange(m, translation)) {
      // Genuine cross-translation mismatch (e.g. BSB "loving devotion" viewed in KJV)
      translationFallbackMark = m;
    }
  }

  // Strong's & text rules highlight only the aligned word(s) inline
  const alignedWords = demoStudyProvider.strongsWordsForVerse?.(verse.ref) ?? [];
  const lowerFull = fullText.toLowerCase();
  const pushSpan = (start: number, end: number, style: MarkStyle, title?: string) => {
    if (start < 0 || end <= start) return;
    if (!spans.some((sp) => start < sp.end && end > sp.start)) {
      spans.push({ start, end, style, title });
    }
  };

  for (const rm of ruleMarks) {
    if (rm.quote) {
      const qLower = rm.quote.toLowerCase();
      let from = 0;
      while (from < lowerFull.length) {
        const idx = lowerFull.indexOf(qLower, from);
        if (idx === -1) break;
        pushSpan(idx, idx + rm.quote.length, rm.style, rm.ruleName);
        from = idx + rm.quote.length;
      }
      continue;
    }

    for (const code of rm.matchedStrongs ?? []) {
      const s = STRONGS_BY_CODE.get(code);
      const tip = s ? `${code} ${s.lemma} (${s.translit}) — ${rm.ruleName}` : rm.ruleName;
      let hitAny = false;

      if (alignedWords.length > 0) {
        for (const [wordSpan, wCode] of alignedWords) {
          if (wCode !== code) continue;
          const wLower = wordSpan.toLowerCase();
          const escaped = wLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`\\b${escaped}\\b`, "gi");
          for (const m of fullText.matchAll(re)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
            hitAny = true;
          }
          if (!hitAny) {
            const idx = lowerFull.indexOf(wLower);
            if (idx !== -1) {
              pushSpan(idx, idx + wordSpan.length, rm.style, tip);
              hitAny = true;
            }
          }
        }
      }

      if (!hitAny) {
        const fallbackRe =
          STRONGS_WORD_PATTERNS[code] ??
          (s
            ? new RegExp(
                `\\b(?:${s.gloss
                  .split(/[,;/]+/)
                  .map((g) => g.trim())
                  .filter((g) => g.length >= 3)
                  .map((g) => g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                  .join("|")})\\b`,
                "gi",
              )
            : null);
        if (fallbackRe) {
          for (const m of fullText.matchAll(fallbackRe)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
          }
        }
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);
  const cleanSpans: TextSpan[] = [];
  for (const sp of spans) {
    const prev = cleanSpans[cleanSpans.length - 1];
    if (!prev || sp.start >= prev.end) cleanSpans.push(sp);
  }

  const children: Array<View.Content<Msg>> = [];
  let cursor = 0;
  for (const sp of cleanSpans) {
    if (sp.start > cursor) children.push(h.text(fullText.slice(cursor, sp.start)));
    children.push(
      h.mark
        .key(`hl:${verse.ref}:${sp.start}`)
        .class(`book-hl hl-${sp.style}`)
        .attr("title", sp.title)
        .children(fullText.slice(sp.start, sp.end)),
    );
    cursor = sp.end;
  }
  if (cursor < fullText.length) children.push(h.text(fullText.slice(cursor)));

  const wrapMark = wholeVerseMark ?? translationFallbackMark;
  if (wrapMark) {
    return h.span
      .class(`book-hl hl-${wrapMark.style}`)
      .attr(
        "title",
        translationFallbackMark
          ? translationFallbackMark.tr
            ? `Anchored in ${translationFallbackMark.tr}: "${translationFallbackMark.quote}"`
            : `Phrase: "${translationFallbackMark.quote}"`
          : undefined,
      )
      .children(...children);
  }
  return h.span.children(...children);
}

function renderInlineNote(
  h: Html.H<Msg>,
  text: string,
  tags: readonly string[],
  computedTags?: readonly string[],
) {
  const parts = renderNoteInlineSegments(h, text, "ir");
  const computedSet = new Set((computedTags ?? []).map((t) => t.toLowerCase()));
  return h.span.class("note-text").children(
    ...parts,
    ...tags.map((t) => {
      const isAuto = computedSet.has(t.toLowerCase());
      return h.button
        .key(`tg:${t}`)
        .class("tag-inline", isAuto && "is-auto")
        .attr("type", "button")
        .attr("title", isAuto ? `Auto-tagged by rule · click to query ${t}` : `Click to query ${t}`)
        .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
        .children(t);
    }),
  );
}

const clearSelectionPatch = {
  selAnchor: null,
  selFocus: null,
  isDragging: false,
  selectedPhrase: null,
  editingNoteStart: null,
  editingNoteEnd: null,
  editingNoteDraft: "",
  touchHistoryOpen: false,
  quickRule: null,
  xrefPreview: null,
  inlineDraft: "",
  inlineCompleteOpen: false,
};

function enterReaderFromRaw($: AppUpdate) {
  resetRawEscape();
  resetPillScrollState(true);
  return $.evolve({
    viewMode: "reader" as const,
    pillHidden: false,
    findOpen: false,
    findNotice: null,
    openPanel:
      $.model.openPanel === "order" || $.model.openPanel === "scope"
        ? ("none" as const)
        : $.model.openPanel,
    chapterPickerBook: null,
    editorFocused: false,
    editorCompleteOpen: false,
    editorCompleteManual: false,
    editorCompleteIndex: 0,
  });
}

type ShellMsgTag = "TogglePanel" | "SetViewMode" | "RawEscape" | "SetDockEdge" | "PickChapterBook" | "ClosePanels" | "SelectChapter" | "JumpToRef" | "NavBack" | "NavForward" | "AppendNextChapter" | "PrependPrevChapter" | "ScrollViewportChanged" | "OpenShareModal" | "CloseShareModal" | "SetShareScope" | "SetShareQuery" | "SetShareTitle" | "ToggleSharePreview" | "ShareLinkBuilt" | "CopyShareLink" | "OpenSharePreview" | "DismissWelcome" | "PreviewChapterStarter" | "DismissChapterStarter" | "RestoreChapterStarter" | "FileDropHover" | "OpenGraphView" | "OpenRoute" | "StartBlankStudy" | "SetTranslation" | "SetV11n" | "SetLayout" | "SetMarginNotes" | "ToggleMarginNote" | "SetFont" | "SetTheme" | "ToggleTheme" | "AuthorDraftInput" | "CommitAuthor" | "StartRecordShortcut" | "CancelRecordShortcut" | "SetShortcutBinding" | "ResetShortcuts" | "DataHydrated" | "Noop";

const shellHandlers: AppHandlerMap<ShellMsgTag> = {
  TogglePanel: ($, { panel }) => {
    const next: Panel = $.model.openPanel === panel ? "none" : panel;
    resetPillScrollState(false);
    const step = $.evolve({
      openPanel: next,
      pillHidden: false,
      chapterPickerBook: null,
      ...(next === "script" ? { scriptTab: "source" as const } : {}),
      recordingShortcutId: null,
      omniIndex: 0,
      omniCompleteOpen: false,
      filterPickerOpen: false,
      filterSearch: "",
    });
    const cmds: AppCmd[] = [];
    if (next === "omni") {
      if (!isFullBsbLoaded()) cmds.push(LoadFullBsb.make().pipe(Command.map(() => Msg.DataHydrated())));
      if (!isSearchPackLoaded()) cmds.push(LoadSearchPack.make().pipe(Command.map(() => Msg.DataHydrated())));
      if ($.model.translation === "KJV" && !isKjvLoaded()) {
        cmds.push(LoadKjv.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      scheduleWarmSearchIndexes($.model.translation);
      cmds.push(
        HtmlCommand.focus(OmniInputRef, () => Msg.Noop()),
        HtmlCommand.select(OmniInputRef, () => Msg.Noop()),
      );
    }
    if (next === "script") {
      if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      if ($.model.scriptTab === "spec" && $.model.skillMd === null) {
        cmds.push(LoadSkillMd.make().pipe(Command.map((content) => Msg.SkillMdLoaded({ content }))));
      }
    }
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  SetViewMode: ($, { mode }) => {
    resetRawEscape();
    if (mode === "raw") {
      let nextSource = $.model.source;
      const cmds: AppCmd[] = [];
      if (!getStudyTools()) {
        cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
      }
      const hasErrors = parseDocument($.model.source).diagnostics.some((d) => d.severity === "error");
      if (!hasErrors) {
        if (isWasmReady()) {
          try {
            nextSource = orderDocument($.model.source, $.model.orderMode);
          } catch {
            // Keep existing source if ordering fails
          }
        } else {
          cmds.push(
            OrderWithWasm.make({
              source: $.model.source,
              mode: $.model.orderMode,
              openScript: false,
            }).pipe(Command.map((res) => Msg.OrderedSource(res))),
          );
        }
      }
      const step = $.evolve({
        viewMode: "raw",
        pillHidden: false,
        source: nextSource,
        chapterEditorDraft: nextSource !== $.model.source ? null : $.model.chapterEditorDraft,
        openPanel: "none",
        chapterPickerBook: null,
        selAnchor: null,
        selFocus: null,
        isDragging: false,
        exportMenuOpen: false,
        recordingShortcutId: null,
        editorCompleteOpen: false,
        editorCompleteManual: false,
        editorCompleteIndex: 0,
        editorCursors: [],
        multiBatchNotice: null,
      });
      return cmds.length > 0 ? step.run(...cmds) : step;
    }
    return enterReaderFromRaw($);
  },
  RawEscape: ($, { nowMs }) => {
    if ($.model.viewMode !== "raw") {
      resetRawEscape();
      return $.evolve(clearSelectionPatch);
    }
    if (consumeRawEscape(nowMs)) {
      const step = enterReaderFromRaw($);
      return $.model.editorFocused
        ? step.run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop()))
        : step;
    }
    const step = $.evolve({
      ...clearSelectionPatch,
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
    });
    return $.model.editorFocused
      ? step.run(HtmlCommand.blur(ScriptEditorRef, () => Msg.Noop()))
      : step;
  },
  SetDockEdge: ($, { edge }) => {
    if ($.model.dockEdge === edge) return $.model;
    resetPillScrollState(true);
    return $.evolve({
      dockEdge: edge,
      pillHidden: false,
    }).run(persistCmd({ ...$.model, dockEdge: edge }));
  },
  PickChapterBook: ($, { book }) => $.evolve({ chapterPickerBook: book }),
  ClosePanels: ($) => {
    resetRawEscape();
    const nextHistory =
      $.model.openPanel === "omni"
        ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
        : [...$.model.omniHistory];
    const historyChanged =
      nextHistory.length !== $.model.omniHistory.length ||
      nextHistory.some((h, i) => h !== $.model.omniHistory[i]);
    const step = $.evolve({
      openPanel: "none",
      chapterPickerBook: null,
      recordingShortcutId: null,
      omniHistory: nextHistory,
      selAnchor: $.model.openPanel === "none" ? null : $.model.selAnchor,
      selFocus: $.model.openPanel === "none" ? null : $.model.selFocus,
      isDragging: false,
      omniCompleteOpen: false,
      filterPickerOpen: false,
      filterSearch: "",
      editorCompleteOpen: false,
      editorCompleteManual: false,
      exportMenuOpen: false,
    });
    return historyChanged ? step.run(persistCmd({ ...$.model, omniHistory: nextHistory })) : step;
  },
  SelectChapter: ($, { chapter }) => {
    resetPillScrollState(true);
    const stream = initialStreamFor(chapter);
    const nextHistory =
      $.model.openPanel === "omni"
        ? pushOmniHistory($.model.omniHistory, $.model.omniInput)
        : [...$.model.omniHistory];
    const nextBackStack = pushNavBackStack($.model.navBackStack, currentNavOrigin($.model), chapter, null);
    const next = { ...$.model, currentChapter: chapter, omniHistory: nextHistory };
    const cmds: AppCmd[] = [
      ...($.model.viewMode === "reader"
        ? [HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop())]
        : []),
      persistCmd(next),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    return $.evolve({
      visibleChapters: stream,
      currentChapter: chapter,
      navElevated: false,
      navShowTitle: false,
      pillHidden: false,
      pendingScrollRef: null,
      chapterEditorDraft: $.model.currentChapter === chapter ? $.model.chapterEditorDraft : null,
      omniHistory: nextHistory,
      navBackStack: nextBackStack,
      navForwardStack: [],
      openPanel: "none",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },
  JumpToRef: ($, { ref }) => {
    const res = buildJumpToRefTransition($.model, ref);
    if (!res) return $.model;
    resetPillScrollState(true);
    return $.evolve(res.patch).run(...res.cmds);
  },
  NavBack: ($) => {
    if ($.model.navBackStack.length === 0) return $.model;
    resetPillScrollState(true);
    const target = $.model.navBackStack[$.model.navBackStack.length - 1];
    const nextBack = $.model.navBackStack.slice(0, -1);
    const cur = currentNavOrigin($.model);
    const nextFwd = pushNavBackStack($.model.navForwardStack, cur, target.chapter, target.ref);
    const stream = initialStreamFor(target.chapter);
    const targetVerse = target.ref ? (resolveLoadedChapterForRef(target.ref)?.vStart ?? null) : null;
    const canScrollVerseNow = targetVerse !== null && VERSE_BY_REF.has(targetVerse);
    const nextModel = { ...$.model, currentChapter: target.chapter };
    const cmds: AppCmd[] = [
      canScrollVerseNow
        ? HtmlCommand.scrollIntoView(VerseRef.at(targetVerse!), () => Msg.Noop(), { block: "center" })
        : HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
      persistCmd(nextModel),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    return $.evolve({
      visibleChapters: stream,
      currentChapter: target.chapter,
      navElevated: false,
      navShowTitle: false,
      pillHidden: false,
      pendingScrollRef: targetVerse && !canScrollVerseNow ? targetVerse : null,
      chapterEditorDraft: $.model.currentChapter === target.chapter ? $.model.chapterEditorDraft : null,
      navBackStack: nextBack,
      navForwardStack: nextFwd,
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      xrefPreview: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },
  NavForward: ($) => {
    if ($.model.navForwardStack.length === 0) return $.model;
    resetPillScrollState(true);
    const target = $.model.navForwardStack[$.model.navForwardStack.length - 1];
    const nextFwd = $.model.navForwardStack.slice(0, -1);
    const cur = currentNavOrigin($.model);
    const nextBack = pushNavBackStack($.model.navBackStack, cur, target.chapter, target.ref);
    const stream = initialStreamFor(target.chapter);
    const targetVerse = target.ref ? (resolveLoadedChapterForRef(target.ref)?.vStart ?? null) : null;
    const canScrollVerseNow = targetVerse !== null && VERSE_BY_REF.has(targetVerse);
    const nextModel = { ...$.model, currentChapter: target.chapter };
    const cmds: AppCmd[] = [
      canScrollVerseNow
        ? HtmlCommand.scrollIntoView(VerseRef.at(targetVerse!), () => Msg.Noop(), { block: "center" })
        : HtmlCommand.scrollIntoView(ReaderTopRef, () => Msg.Noop()),
      persistCmd(nextModel),
      ...loadBooksForChapters(stream, $.model.translation),
    ];
    return $.evolve({
      visibleChapters: stream,
      currentChapter: target.chapter,
      navElevated: false,
      navShowTitle: false,
      pillHidden: false,
      pendingScrollRef: targetVerse && !canScrollVerseNow ? targetVerse : null,
      chapterEditorDraft: $.model.currentChapter === target.chapter ? $.model.chapterEditorDraft : null,
      navBackStack: nextBack,
      navForwardStack: nextFwd,
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      selAnchor: null,
      selFocus: null,
      xrefPreview: null,
      isDragging: false,
      inlineDraft: "",
    }).run(...cmds);
  },

  // Infinite scroll: seamlessly append next chapter or prepend previous chapter
  AppendNextChapter: ($) => {
    const last = $.model.visibleChapters[$.model.visibleChapters.length - 1];
    if (!last) return $.model;
    const next = nextLoadedChapter(last);
    if (!next || $.model.visibleChapters.includes(next)) return $.model;
    const step = $.evolve({
      visibleChapters: [...$.model.visibleChapters, next],
    });
    const cmds = loadBooksForChapters([next], $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  PrependPrevChapter: ($) => {
    const first = $.model.visibleChapters[0];
    if (!first) return $.model;
    const prev = prevLoadedChapter(first);
    if (!prev || $.model.visibleChapters.includes(prev)) return $.model;
    resetPillScrollState(true);
    const step = $.evolve({
      visibleChapters: [prev, ...$.model.visibleChapters],
      currentChapter: prev,
      pillHidden: false,
    });
    const cmds: AppCmd[] = [
      ...loadBooksForChapters([prev], $.model.translation),
      AnimatePrevChapter.make({ chapter: prev }),
    ];
    return step.run(...cmds);
  },
  ScrollViewportChanged: ($, { chapter, elevated, showTitle, pillHidden }) =>
    $.model.currentChapter === chapter &&
    $.model.navElevated === elevated &&
    $.model.navShowTitle === showTitle &&
    $.model.pillHidden === pillHidden
      ? $.model
      : $.evolve({
          currentChapter: chapter,
          navElevated: elevated,
          navShowTitle: showTitle,
          pillHidden,
        }),

  // Effortless drag-to-select multiple verses in sequence (plus Shift+Click!)
  OpenShareModal: ($, { scope: optScope, query: optQuery, forceLink }) => {
    const ws = getDerivedWorkspace($.model.source, $.model.layers, $.model.translation);
    // If a user tries to share without any notes (and didn't explicitly pick the Read-only link tab),
    // assume they want to share a verse or passage card from the current chapter.
    if (!forceLink && ws.allNotes.length === 0) {
      return openEngraverStep($, { mode: "passage", chapter: $.model.currentChapter });
    }
    const scope: ShareScopeKind = optScope ?? "full";
    const defaultQuery = `artifacts where ref in ${$.model.currentChapter}`;
    const nextQuery = optQuery !== undefined && optQuery.trim() ? optQuery : defaultQuery;
    const effectiveQ =
      scope === "query"
        ? nextQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const docTitle = ws.doc.header.title;
    const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      openPanel: "none",
      exportMenuOpen: false,
      engraveOpen: false,
      shareModalOpen: true,
      shareScope: scope,
      shareQuery: nextQuery,
      shareTitle: nextTitle,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareUrl: null,
      shareHashChars: 0,
      shareTooLarge: false,
      shareSummary: "",
      sharePreviewLeaf: "",
      sharePreviewOpen: false,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: nextTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  CloseShareModal: ($) => $.evolve({ shareModalOpen: false, shareCopied: false }),
  SetShareScope: ($, { scope }) => {
    const nextQuery =
      scope === "query" && !$.model.shareQuery.trim()
        ? `artifacts where ref in ${$.model.currentChapter}`
        : $.model.shareQuery;
    const effectiveQ =
      scope === "query"
        ? nextQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const docTitle = parseDocument($.model.source).header.title;
    const nextTitle = defaultShareTitle(docTitle, scope, $.model.currentChapter);
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareScope: scope,
      shareQuery: nextQuery,
      shareTitle: nextTitle,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: nextTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  SetShareQuery: ($, { value }) => {
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareScope: "query",
      shareQuery: value,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareError: null,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: value,
        titleOverride: $.model.shareTitle,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  SetShareTitle: ($, { value }) => {
    const scope = $.model.shareScope;
    const effectiveQ =
      scope === "query"
        ? $.model.shareQuery
        : scope === "chapter"
          ? $.model.currentChapter
          : scope === "book"
            ? (parseRef($.model.currentChapter)?.book ?? $.model.currentChapter)
            : "";
    const nextSeq = $.model.shareReqSeq + 1;
    return $.evolve({
      shareTitle: value,
      shareReqSeq: nextSeq,
      shareBuilding: true,
      shareCopied: false,
    }).run(
      BuildShareLink.make({
        requestSeq: nextSeq,
        source: $.model.source,
        query: effectiveQ,
        titleOverride: value,
        translation: $.model.translation,
      }).pipe(Command.map((res) => Msg.ShareLinkBuilt(res))),
    );
  },
  ToggleSharePreview: ($) => $.evolve({ sharePreviewOpen: !$.model.sharePreviewOpen }),
  ShareLinkBuilt: ($, res) => {
    if (res.requestSeq !== $.model.shareReqSeq) return $.model;
    return $.evolve({
      shareBuilding: false,
      shareUrl: res.ok ? res.url : null,
      shareHashChars: res.hashChars,
      shareTooLarge: res.tooLarge,
      shareSummary: res.summary,
      sharePreviewLeaf: res.leafSource,
      shareError: res.ok ? null : res.error,
    });
  },
  CopyShareLink: ($) => {
    const url = $.model.shareUrl;
    if (!url || $.model.shareTooLarge) return $.model;
    return $.evolve({ shareCopied: true }).run(CopyToClipboard.make({ text: url }));
  },
  OpenSharePreview: ($) => {
    const url = $.model.shareUrl;
    if (!url || $.model.shareTooLarge) return $.model;
    return $.run(OpenUrlInNewTab.make({ url }));
  },
  DismissWelcome: ($) => $.evolve({ welcomeDismissed: true }),
  PreviewChapterStarter: ($, { chapter, starterId, ref }) => {
    const cur = $.model.previewedStarter;
    const isSame = cur !== null && cur.chapter === chapter && cur.starterId === starterId;
    if (isSame) return $.evolve({ previewedStarter: null });
    const step = $.evolve({ previewedStarter: { chapter, starterId } });
    const parsed = parseRef(ref);
    if (!parsed) return step;
    const targetChap = `${parsed.book}.${parsed.chapter ?? 1}`;
    const cmds = loadBooksForChapters([targetChap], $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  DismissChapterStarter: ($, { chapter }) => {
    const nextPreview =
      $.model.previewedStarter?.chapter === chapter ? null : $.model.previewedStarter;
    return $.model.dismissedChapterStarters.includes(chapter)
      ? $.evolve({ previewedStarter: nextPreview })
      : $.evolve({
          dismissedChapterStarters: [...$.model.dismissedChapterStarters, chapter],
          previewedStarter: nextPreview,
        });
  },
  RestoreChapterStarter: ($, { chapter }) =>
    $.evolve({
      dismissedChapterStarters: $.model.dismissedChapterStarters.filter((c) => c !== chapter),
      openPanel: $.model.openPanel === "omni" ? "none" : $.model.openPanel,
    }),
  FileDropHover: ($, { active }) => $.evolve({ fileDropActive: active }),
  OpenGraphView: ($, { tab }) => {
    const url = tab === "history" ? "/graph?tab=history" : "/graph";
    return $.run(persistCmd($.model), NavigateToUrl.make({ url }));
  },
  OpenRoute: ($, { url }) => $.run(persistCmd($.model), NavigateToUrl.make({ url })),
  StartBlankStudy: ($) => {
    const blank = makeBlankLeafSource(blankStudyAuthorSlug($.model));
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = { ...$.model, source: blank, layers: [], presetId: "saved", syncEditRev: nextRev };
    return $.evolve({
      source: blank,
      layers: [],
      presetId: "saved",
      chapterEditorDraft: null,
      syncEditRev: nextRev,
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  SetTranslation: ($, { translation }) => {
    const cmds: AppCmd[] = [
      persistCmd({ ...$.model, translation }),
      ...(translation === "KJV" ? loadBooksForChapters($.model.visibleChapters, "KJV") : []),
    ];
    return $.evolve({ translation }).run(...cmds);
  },
  SetV11n: ($, { v11n }) =>
    $.evolve({ viewV11n: v11n }).run(persistCmd({ ...$.model, viewV11n: v11n })),
  SetLayout: ($, { layout }) =>
    $.evolve({ layout }).run(persistCmd({ ...$.model, layout })),
  SetMarginNotes: ($, { mode }) =>
    $.evolve({ marginNotes: mode, toggledMarginRefs: [] }).run(
      persistCmd({ ...$.model, marginNotes: mode }),
    ),
  ToggleMarginNote: ($, { ref }) => {
    const has = $.model.toggledMarginRefs.includes(ref);
    const next = has
      ? $.model.toggledMarginRefs.filter((r) => r !== ref)
      : [...$.model.toggledMarginRefs, ref];
    return $.evolve({ toggledMarginRefs: next });
  },
  SetFont: ($, { font }) => {
    const cmds: AppCmd[] = [persistCmd({ ...$.model, font })];
    if (font === "literata" || font === "mono") cmds.push(LoadFontStyle.make({ family: font }));
    return $.evolve({ font }).run(...cmds);
  },
  SetTheme: ($, { theme }) => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("theme-ink", theme === "ink");
    }
    return $.evolve({ theme }).run(persistCmd({ ...$.model, theme }));
  },
  ToggleTheme: ($) => {
    const nextTheme = $.model.theme === "paper" ? "ink" : "paper";
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("theme-ink", nextTheme === "ink");
    }
    return $.evolve({ theme: nextTheme, openPanel: "none" }).run(
      persistCmd({ ...$.model, theme: nextTheme }),
    );
  },
  AuthorDraftInput: ($, { value }) => $.evolve({ authorDraft: value }),
  CommitAuthor: ($) => {
    const slug = sanitizeAuthorSlug($.model.authorDraft);
    const nextSource = slug ? updateHumanHeaderActor($.model.source, `human:${slug}`) : $.model.source;
    const sourceChanged = nextSource !== $.model.source;
    const nextRev = sourceChanged ? $.model.syncEditRev + 1 : $.model.syncEditRev;
    const nextModel = {
      ...$.model,
      authorId: slug,
      authorDraft: slug,
      source: nextSource,
      presetId: sourceChanged ? "saved" : $.model.presetId,
      syncEditRev: nextRev,
    };
    return $.evolve({
      authorId: slug,
      authorDraft: slug,
      source: nextSource,
      presetId: nextModel.presetId,
      syncEditRev: nextRev,
    }).run(...(sourceChanged ? persistSourceCmds($.model, nextModel, nextRev) : [persistCmd(nextModel)]));
  },
  StartRecordShortcut: ($, { id }) =>
    $.evolve({
      recordingShortcutId: $.model.recordingShortcutId === id ? null : id,
    }),
  CancelRecordShortcut: ($) => $.evolve({ recordingShortcutId: null }),
  SetShortcutBinding: ($, { id, combo }) => {
    const nextBindings = applyShortcutOverride($.model.keybindings, id as ShortcutId, combo);
    return $.evolve({
      keybindings: nextBindings,
      recordingShortcutId: null,
    }).run(persistCmd({ ...$.model, keybindings: nextBindings }));
  },
  ResetShortcuts: ($) =>
    $.evolve({
      keybindings: {},
      recordingShortcutId: null,
    }).run(persistCmd({ ...$.model, keybindings: {} })),
  DataHydrated: ($) => {
    scheduleWarmSearchIndexes($.model.translation);
    const pending = $.model.pendingScrollRef;
    if (pending && VERSE_BY_REF.has(pending)) {
      return $.evolve({ dataRev: $.model.dataRev + 1, pendingScrollRef: null }).run(
        HtmlCommand.scrollIntoView(VerseRef.at(pending), () => Msg.Noop(), { block: "center" }),
      );
    }
    return $.evolve({ dataRev: $.model.dataRev + 1 });
  },
  Noop: ($) => $.model,
};

const dispatchMsg = ($: AppUpdate, msg: Msg): AppStep => {
  const handler = allHandlers[msg._tag] as ($: AppUpdate, m: Msg) => AppStep;
  return handler($, msg);
};

const allHandlers: AppHandlerMap = {
  ...shellHandlers,
  ...makeOmniboxHandlers(dispatchMsg),
  ...passageModalHandlers,
  ...scriptDrawerHandlers,
  ...syncHandlers,
  ...engraverHandlers,
};

export const App = AppDef.make({
  init: ($) => {
    const saved = loadSavedWorkspace();
    const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const urlRefParam = urlParams?.get("ref") ?? null;
    const urlTarget = urlRefParam ? resolveLoadedChapterForRef(urlRefParam) : null;
    const urlTranslation = urlParams ? parseUrlTranslationParam(urlParams) : null;
    const startChapter =
      urlTarget?.chap ??
      (saved?.currentChapter && LOADED_CHAPTER_SET.has(saved.currentChapter)
        ? saved.currentChapter
        : initialPreset.chapter);
    const startEndChapter = urlTarget?.endChap ?? startChapter;
    const startSource = saved?.source ?? initialPreset.source;
    const startLayers = saved?.layers ? [...saved.layers] : [];
    const startTranslation = urlTranslation ?? saved?.translation ?? "BSB";
    const startFont = saved?.font ?? "newsreader";
    const savedEngrave = loadSavedEngraveOptions();
    const startCommits =
      saved?.commits && saved.commits.length > 0
        ? sanitizeStudyCommits(saved.commits, layersSignature)
        : [
            {
              id: "c:init",
              message: "Initial study snapshot",
              timestampSec: Math.floor(Date.now() / 1000),
              source: startSource,
              layers: startLayers,
            },
          ];

    const initialModel: Model = {
      presetId: saved ? "saved" : initialPreset.id,
      source: startSource,
      layers: startLayers,
      commits: startCommits,
      expandedCommitId: null,
      pendingImport: null,
      importError: null,
      pasteImportOpen: false,
      pasteImportDraft: "",
      exportMenuOpen: false,
      shareModalOpen: false,
      shareScope: "full",
      shareQuery: "",
      shareTitle: "",
      shareReqSeq: 0,
      shareBuilding: false,
      shareUrl: null,
      shareHashChars: 0,
      shareTooLarge: false,
      shareSummary: "",
      sharePreviewLeaf: "",
      sharePreviewOpen: false,
      shareError: null,
      shareCopied: false,
      engraveOpen: false,
      engraveMode: "note",
      engraveNoteId: null,
      engraveChapter: startChapter,
      engravePassageRef: null,
      engraveTheme: savedEngrave.theme,
      engraveShape: savedEngrave.shape,
      engraveShowScripture: savedEngrave.showScripture,
      engraveShowTags: savedEngrave.showTags,
      engraveShowAuthor: savedEngrave.showAuthor,
      engraveIncludeAi: savedEngrave.includeAi,
      engraveReqSeq: 0,
      engraveRendering: false,
      engraveSlides: [],
      engraveStats: "",
      engraveError: null,
      engraveNotice: null,
      visibleChapters: initialStreamFor(startChapter, startEndChapter),
      currentChapter: startChapter,
      navElevated: false,
      navShowTitle: false,
      pillHidden: false,
      dockEdge:
        saved?.dockEdge === "top" ||
        saved?.dockEdge === "left" ||
        saved?.dockEdge === "right" ||
        saved?.dockEdge === "bottom"
          ? saved.dockEdge
          : "bottom",
      pendingScrollRef: urlTarget?.vStart && !VERSE_BY_REF.has(urlTarget.vStart) ? urlTarget.vStart : null,
      openPanel: "none",
      viewMode: "reader",
      chapterPickerBook: null,
      scriptTab: "source",
      scriptScope: "chapter",
      chapterEditorDraft: null,
      selAnchor: urlTarget?.vStart ?? null,
      selFocus: urlTarget?.vEnd ?? null,
      isDragging: false,
      selectedPhrase: null,
      editingNoteStart: null,
      editingNoteEnd: null,
      editingNoteDraft: "",
      touchHistoryOpen: false,
      quickRule: null,
      xrefPreview: null,
      inlineDraft: "",
      inlineCursor: 0,
      inlineCompleteOpen: false,
      inlineCompleteManual: false,
      inlineCompleteIndex: 0,
      omniInput: "",
      omniCursor: 0,
      omniIndex: 0,
      omniCompleteOpen: false,
      omniCompleteIndex: 0,
      omniHistory: saved?.omniHistory ? [...saved.omniHistory].slice(0, 8) : [],
      navBackStack: [],
      navForwardStack: [],
      filterPickerOpen: false,
      filterSearch: "",
      editorCursor: startSource.length,
      editorFocused: false,
      editorCompleteOpen: false,
      editorCompleteManual: false,
      editorCompleteIndex: 0,
      editorCursors: [],
      multiBatchDraft: "",
      multiBatchNotice: null,
      rawRefHover: null,
      findOpen: false,
      findReplaceExpanded: false,
      findQuery: "",
      findReplace: "",
      findCaseSensitive: false,
      findWholeWord: false,
      findUseRegex: false,
      findActiveIndex: 0,
      findNotice: null,
      guideShowAll: false,
      guideActiveIndex: 0,
      copiedItem: null,
      welcomeDismissed: false,
      fileDropActive: false,
      accountUserId: null,
      accountUserName: null,
      accountStatus: "disconnected",
      accountJustSignedIn: false,
      accountRev: 0,
      accountMarksCount: 0,
      accountNotesCount: 0,
      accountReadsCount: 0,
      accountError: null,
      coldBackupConnected: false,
      coldBackupOwner: null,
      coldBackupRepo: null,
      coldBackupBranch: "main",
      coldBackupPath: "study.leaf",
      coldBackupDirty: false,
      coldBackupLastAt: null,
      coldBackupLastCommitSha: null,
      coldBackupBusy: false,
      coldBackupError: null,
      coldBackupCommits: [],
      coldBackupHistoryLoading: false,
      coldBackupHistoryLoaded: false,
      coldBackupDiffRev: 0,
      coldBackupLoadingDiffSha: null,
      exportsSectionOpen: false,
      obsFolderName: null,
      obsLastSyncedAt: null,
      obsSyncing: false,
      obsError: null,
      ghOAuthEnabled: false,
      ghOAuthStep: "idle",
      ghLogin: null,
      ghRepos: [],
      ghError: null,
      syncEditRev: 0,
      translation: startTranslation,
      viewV11n: saved?.viewV11n ?? "eng",
      layout: saved?.layout ?? "paragraph",
      marginNotes: saved?.marginNotes ?? "markers",
      toggledMarginRefs: [],
      theme: saved?.theme ?? "paper",
      font: startFont,
      orderMode: normalizeSavedOrderMode(saved?.orderMode),
      authorId: saved?.authorId ?? "",
      authorDraft: saved?.authorId ?? "",
      keybindings: saved?.keybindings ? { ...saved.keybindings } : {},
      recordingShortcutId: null,
      dataRev: 0,
      skillMd: null,
      dismissedChapterStarters: [],
      previewedStarter: null,
    };

    const cmds: AppCmd[] = [
      HydrateVault.make().pipe(
        Command.map((res) =>
          Msg.VaultHydrated({
            source: res.workspace?.source ?? null,
            layers: res.workspace?.layers ? [...res.workspace.layers] : [],
            commits: res.commits.length > 0 ? sanitizeStudyCommits(res.commits, layersSignature) : [],
            oauthEnabled: res.oauthEnabled,
            obsidianFolder: res.obsidianFolder,
            account: res.account,
            accountJustSignedIn: res.accountJustSignedIn,
            accountError: res.accountError,
            oauthCode: res.oauthCallback?.code ?? null,
            oauthInstallationId: res.oauthCallback?.installationId ?? null,
            oauthError: res.oauthError,
          }),
        ),
      ),
    ];
    if (urlTarget?.vStart && VERSE_BY_REF.has(urlTarget.vStart)) {
      cmds.push(HtmlCommand.scrollIntoView(VerseRef.at(urlTarget.vStart), () => Msg.Noop(), { block: "center" }));
    }
    cmds.push(...loadBooksForChapters(initialModel.visibleChapters, startTranslation));
    if (!isSuggestionsLoaded()) {
      cmds.push(LoadRouteBibleSuggestions.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (startLayers.length > 0 || urlTarget?.vStart) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (startFont === "literata" || startFont === "mono") {
      cmds.push(LoadFontStyle.make({ family: startFont }));
    }

    return cmds.length > 0 ? $.set(initialModel).run(...cmds) : $.set(initialModel);
  },

  subscriptions: ({ model }) => {
    const shortcutMessageFor = (id: ShortcutId): Msg => {
      switch (id) {
        case "omnibox":
        case "omnibox_slash":
          return Msg.TogglePanel({ panel: "omni" });
        case "chapters":
          return Msg.TogglePanel({ panel: "chapter" });
        case "prev_chapter":
          return Msg.PrependPrevChapter();
        case "next_chapter":
          return Msg.AppendNextChapter();
        case "graph":
          return Msg.OpenGraphView({ tab: "xrefs" });
        case "raw":
          return Msg.SetViewMode({ mode: model.viewMode === "raw" ? "reader" : "raw" });
        case "script":
          return Msg.TogglePanel({ panel: "script" });
        case "display":
          return Msg.TogglePanel({ panel: "display" });
        case "shortcuts":
          return Msg.TogglePanel({ panel: "shortcuts" });
        case "translation":
          return Msg.SetTranslation({ translation: model.translation === "BSB" ? "KJV" : "BSB" });
        case "theme":
          return Msg.ToggleTheme();
        case "layout":
          return Msg.SetLayout({ layout: model.layout === "paragraph" ? "vbv" : "paragraph" });
        case "mark_read":
          return Msg.MarkReadToday({ ref: model.currentChapter });
      }
    };

    const userShortcuts: Array<HtmlKeyboard.Shortcut<Msg>> = [];
    for (const cmd of SHORTCUT_COMMANDS) {
      const combo = resolveShortcutCombo(cmd.id, model.keybindings);
      const parsed = parseShortcutCombo(combo);
      if (!parsed) continue;
      const isLetter = /^[a-z]$/i.test(parsed.key);
      userShortcuts.push({
        key: parsed.key,
        mod: parsed.mod || undefined,
        alt: parsed.alt || undefined,
        shift: isLetter ? parsed.shift : parsed.shift ? true : undefined,
        whileTyping: cmd.whileTyping || parsed.mod || undefined,
        whileModal: cmd.whileModal || parsed.mod || undefined,
        message: shortcutMessageFor(cmd.id),
      });
    }

    const recId = model.recordingShortcutId;
    return [
      recId !== null
        ? HtmlSubscription.onDocument(
            "keydown",
            (ev) => {
              if (ev.key === "Escape") return Msg.CancelRecordShortcut();
              if (ev.key === "Backspace" || ev.key === "Delete") {
                return Msg.SetShortcutBinding({ id: recId, combo: "" });
              }
              const combo = eventToShortcutCombo(ev);
              return combo ? Msg.SetShortcutBinding({ id: recId, combo }) : undefined;
            },
            { preventDefault: true },
          )
        : HtmlSubscription.onDocument(
            "keydown",
            HtmlKeyboard.shortcuts([
              ...userShortcuts,
              ...(model.viewMode === "raw" &&
              !model.shareModalOpen &&
              !model.engraveOpen &&
              model.openPanel !== "omni"
                ? [
                    {
                      key: "f",
                      mod: true,
                      alt: true,
                      whileTyping: true,
                      whileModal: true,
                      message: Msg.OpenScriptFind({ withReplace: true }),
                    },
                    {
                      key: "h",
                      mod: true,
                      whileTyping: true,
                      whileModal: true,
                      message: Msg.OpenScriptFind({ withReplace: true }),
                    },
                    {
                      key: "f",
                      mod: true,
                      whileTyping: true,
                      whileModal: true,
                      message: Msg.OpenScriptFind({ withReplace: false }),
                    },
                  ]
                : []),
              {
                key: "Escape",
                whileTyping:
                  model.xrefPreview !== null ||
                  model.shareModalOpen ||
                  model.engraveOpen ||
                  (model.viewMode === "raw" && (model.findOpen || model.editorCursors.length > 1)),
                whileModal: true,
                message:
                  model.engraveOpen
                    ? Msg.CloseEngraver()
                    : model.shareModalOpen
                      ? Msg.CloseShareModal()
                      : model.exportMenuOpen
                        ? Msg.CloseExportMenu()
                        : model.xrefPreview !== null
                          ? Msg.CloseXrefPreview()
                          : model.viewMode === "raw" && model.editorCursors.length > 1
                            ? Msg.ClearMultiCursors({})
                            : model.viewMode === "raw" && model.findOpen
                              ? Msg.CloseScriptFind()
                              : model.openPanel !== "none"
                                ? Msg.ClosePanels()
                                : model.viewMode === "raw"
                                  ? Msg.RawEscape({})
                                  : Msg.ClearSelection(),
              },
              ...(model.openPanel === "omni"
                ? [
                    {
                      key: "Enter",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniConfirm(),
                    },
                    {
                      key: "ArrowDown",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniMove({ delta: 1 }),
                    },
                    {
                      key: "ArrowUp",
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.OmniMove({ delta: -1 }),
                    },
                    ...(!model.omniInput.trim() && !model.filterPickerOpen
                      ? [
                          {
                            key: "ArrowRight",
                            whileTyping: false,
                            whileModal: true,
                            message: Msg.OmniMove({ delta: 1 }),
                          },
                          {
                            key: "ArrowLeft",
                            whileTyping: false,
                            whileModal: true,
                            message: Msg.OmniMove({ delta: -1 }),
                          },
                        ]
                      : []),
                  ]
                : []),
              ...(model.navBackStack.length > 0 && model.openPanel !== "omni"
                ? [
                    {
                      key: "ArrowLeft",
                      alt: true,
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.NavBack(),
                    },
                  ]
                : []),
              ...(model.navForwardStack.length > 0 && model.openPanel !== "omni"
                ? [
                    {
                      key: "ArrowRight",
                      alt: true,
                      whileTyping: false,
                      whileModal: true,
                      message: Msg.NavForward(),
                    },
                  ]
                : []),
            ]),
            { preventDefault: true },
          ),
      HtmlSubscription.onDocument("pointerup", () => Msg.DocumentPointerUp()),
      HtmlSubscription.onDocument("pointercancel", () => Msg.DocumentPointerUp()),
      HtmlSubscription.onWindow("scroll", () =>
        checkScrollPosition(
          model.currentChapter,
          model.navElevated,
          model.navShowTitle,
          model.pillHidden,
          model.openPanel !== "none",
        ),
      ),
      HtmlSubscription.onCustomEvent("interleaf:drop-hover", ({ detail }) =>
        typeof detail === "boolean" ? Msg.FileDropHover({ active: detail }) : undefined,
      ),
      HtmlSubscription.onCustomEvent("interleaf:drop-file", ({ detail }) => {
        if (
          detail &&
          typeof detail === "object" &&
          typeof (detail as { filename?: unknown }).filename === "string" &&
          typeof (detail as { content?: unknown }).content === "string"
        ) {
          const d = detail as { filename: string; content: string };
          return Msg.LoadedLeafFile({ file: { filename: d.filename, content: d.content } });
        }
        return undefined;
      }),
      HtmlSubscription.onCustomEvent("interleaf:account", ({ detail }) => {
        if (!detail || typeof detail !== "object") return undefined;
        const ev = detail as AccountEvent;
        if (!ev.type) return undefined;
        return Msg.AccountEventReceived({
          type: ev.type,
          status: ev.status ?? null,
          rev: ev.rev ?? null,
          source: ev.source ?? null,
          userId: ev.userId ?? null,
          userName: ev.userName ?? null,
          self: Boolean(ev.self),
          marks: ev.stats?.marks ?? null,
          notes: ev.stats?.notes ?? null,
          reads: ev.stats?.reads ?? null,
          coldBackup: ev.coldBackup
            ? {
                configured: ev.coldBackup.configured,
                connected: ev.coldBackup.connected,
                owner: ev.coldBackup.owner,
                repo: ev.coldBackup.repo,
                branch: ev.coldBackup.branch,
                path: ev.coldBackup.path,
                dirty: ev.coldBackup.dirty,
                lastBackedUpAt: ev.coldBackup.lastBackedUpAt,
                lastCommitSha: ev.coldBackup.lastCommitSha,
                nextBackupAt: ev.coldBackup.nextBackupAt,
                lastError: ev.coldBackup.lastError,
              }
            : null,
          error: ev.error ?? null,
        });
      }),
      ...(!model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts"
        ? [Subscription.make("dock-edge-drag", dockEdgeDragStream)]
        : []),
      ...(model.openPanel === "none" &&
      model.selAnchor === null &&
      model.xrefPreview === null &&
      model.visibleChapters[0] &&
      prevLoadedChapter(model.visibleChapters[0])
        ? [Subscription.make("pull-prev-chapter", pullPrevChapterStream)]
        : []),
    ];
  },

  update: dispatchMsg,

  view: (h, model) => {
    const tools = getStudyTools();
    const ws = getDerivedWorkspace(model.source, model.layers, model.translation);
    const {
      doc,
      marksByVerse,
      xrefsByVerse,
      notesByVerse,
      chapterNotesByChapter,
      bookNotesByBook,
    } = ws;

    const sel = activeSelection(model);
    const selectedSet = new Set(sel?.verses ?? []);
    const toggledMarginSet = new Set(model.toggledMarginRefs);
    const todayIso = new Date().toISOString().slice(0, 10);
    const readsByChapter = new Map<string, ReadArtifact[]>();
    for (const a of doc.artifacts) {
      if (a.kind !== "read") continue;
      const list = readsByChapter.get(a.ref) ?? [];
      list.push(a);
      readsByChapter.set(a.ref, list);
    }

    const scriptState = computeScriptDrawerState(model, ws, todayIso, tools);
    const { suggestionCount } = scriptState;

    const firstVisible = model.visibleChapters[0];
    const lastVisible = model.visibleChapters[model.visibleChapters.length - 1];
    const prevChap = firstVisible ? prevLoadedChapter(firstVisible) : null;
    const nextChap = lastVisible ? nextLoadedChapter(lastVisible) : null;
    const isMultiVerseDrag = model.isDragging && model.selAnchor !== null && model.selAnchor !== model.selFocus;
    const effectiveDockEdge: DockEdge =
      model.viewMode === "raw" && model.dockEdge === "top" ? "bottom" : model.dockEdge;

    return h.div
      .class(
        "page",
        `theme-${model.theme}`,
        `font-${model.font}`,
        model.viewMode === "raw" && "is-raw-mode",
        model.viewMode === "reader" && effectiveDockEdge === "top" && "has-top-dock",
        model.openPanel === "script" && "is-script-open",
        isMultiVerseDrag && "is-dragging",
      )
      .children(
      h.div.ref(ReaderTopRef).class("top-anchor"),

      // =====================================================================
      // LAYER 0A — FLOATING TOP PILL FOR RAW .LEAF WORKSPACE (matches Reader pill)
      // =====================================================================
      !model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts"
        ? renderRawTopPill(h, model, scriptState.needsCanonicalFormat)
        : null,

      // =====================================================================
      // LAYER 0 — FLOATING WHISPER-QUIET PILL + READER/RAW FAB & POPOVERS
      // =====================================================================
      !model.shareModalOpen &&
      model.selAnchor === null &&
      model.openPanel !== "omni" &&
      model.openPanel !== "shortcuts"
        ? h.nav
            .class(
              "float-dock",
              (model.openPanel === "chapter" || model.openPanel === "display" || model.openPanel === "script") &&
                "has-popover",
              model.pillHidden &&
                model.viewMode === "reader" &&
                model.openPanel === "none" &&
                "is-scroll-hidden",
            )
            .attr("data-dock-edge", effectiveDockEdge)
            .attr("aria-label", "Reader navigation and controls")
            .children(
              model.viewMode === "reader" && model.navBackStack.length > 0
                ? (() => {
                    const back = model.navBackStack[model.navBackStack.length - 1];
                    const backLabel = humanRefLabel(back.ref ?? back.chapter);
                    return h.button
                      .class("raw-fab nav-back-fab")
                      .attr("type", "button")
                      .attr("aria-label", `Back to ${backLabel}`)
                      .attr("title", `Back to ${backLabel} (Alt+←)`)
                      .on("click", Msg.NavBack())
                      .children(icon(h, I.arrowLeft, 16));
                  })()
                : null,
              h.div.class("float-pill").children(
                h.a
                  .class("pill-brand-link")
                  .attr("href", "/landing")
                  .attr("aria-label", "Interleaf overview")
                  .attr("title", "Interleaf")
                  .children(h.span.class("nav-brand-mark").children(interleafBrandIcon(h, 20, "nav"))),
                h.button
                  .class("pill-passage-btn", model.openPanel === "chapter" && "is-open")
                  .attr("type", "button")
                  .attr("aria-label", `Choose book and chapter (currently ${humanRefLabel(model.currentChapter)})`)
                  .attr("aria-expanded", model.openPanel === "chapter" ? "true" : "false")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("chapters", model.keybindings));
                      const cur = humanRefLabel(model.currentChapter);
                      return k ? `Choose book & chapter — ${cur} (${k})` : `Choose book & chapter — ${cur}`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "chapter" }))
                  .children(
                    h.span.class("pill-passage-label").children(humanRefLabel(model.currentChapter)),
                  ),
                h.span.class("pill-sep").attr("aria-hidden", "true"),
                h.button
                  .class("pill-ico-btn pill-aa-btn", model.openPanel === "display" && "is-open")
                  .attr("type", "button")
                  .attr("aria-label", `Reading display settings (${model.translation})`)
                  .attr("aria-expanded", model.openPanel === "display" ? "true" : "false")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("display", model.keybindings));
                      return k
                        ? `Display & translation (${model.translation}) (${k})`
                        : `Display & translation (${model.translation})`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "display" }))
                  .children("Aa"),
                h.button
                  .class("pill-ico-btn pill-controls-btn", model.openPanel === "script" && "is-open")
                  .attr("type", "button")
                  .attr("aria-expanded", model.openPanel === "script" ? "true" : "false")
                  .attr("aria-label", "Study controls: files, sync, history, JSON and skill")
                  .attr(
                    "title",
                    (() => {
                      const k = formatShortcutCombo(resolveShortcutCombo("script", model.keybindings));
                      const suffix = k ? ` (${k})` : "";
                      return suggestionCount > 0
                        ? `${suggestionCount} syntax suggestion${suggestionCount === 1 ? "" : "s"} · study controls${suffix}`
                        : model.accountUserId
                          ? `route.bible · ${model.accountStatus === "connected" ? "Live" : model.accountStatus}${suffix}`
                          : `Study controls, files & history${suffix}`;
                    })(),
                  )
                  .on("click", Msg.TogglePanel({ panel: "script" }))
                  .children(
                    icon(h, I.sliders, 15),
                    model.openPanel !== "script" && suggestionCount > 0
                      ? h.span.class("guide-dot")
                      : model.openPanel !== "script" && model.accountUserId && model.accountStatus === "reconnecting"
                        ? h.span.class("sync-dot is-warn")
                        : null,
                  ),
                (() => {
                  const omniKey = formatShortcutCombo(resolveShortcutCombo("omnibox", model.keybindings)) || "⌘K";
                  return h.button
                    .class("pill-ico-btn pill-search-btn")
                    .attr("type", "button")
                    .attr("aria-label", `Search, jump to passage, or run command (${omniKey})`)
                    .attr("title", `Search & jump (${omniKey})`)
                    .on("click", Msg.TogglePanel({ panel: "omni" }))
                    .children(icon(h, I.search, 15));
                })(),
                h.span
                  .class("pill-drag-grip")
                  .attr("title", "Drag to dock pill on any screen edge")
                  .attr("aria-hidden", "true")
                  .children(
                    h.svg
                      .attrs({
                        viewBox: "0 0 10 14",
                        width: "10",
                        height: "14",
                        fill: "currentColor",
                        "aria-hidden": "true",
                      })
                      .children(
                        h.path.attrs({
                          d: "M2.5 2.5h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 6.2h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9zM2.5 9.9h1.6v1.6H2.5zm3.4 0h1.6v1.6H5.9z",
                        }),
                      ),
                  ),
              ),

              // Whisper-quiet sibling FAB: toggles between Reader and Raw .leaf
              (() => {
                const rawKey = formatShortcutCombo(resolveShortcutCombo("raw", model.keybindings));
                const rawSuffix = rawKey ? ` (${rawKey})` : "";
                const isRaw = model.viewMode === "raw";
                return h.button
                  .class("raw-fab", isRaw && "is-raw")
                  .attr("type", "button")
                  .attr("aria-pressed", isRaw ? "true" : "false")
                  .attr("aria-label", isRaw ? "Switch to Reader view" : "Switch to Raw .leaf view")
                  .attr("title", isRaw ? `Reader view${rawSuffix}` : `Raw .leaf view${rawSuffix}`)
                  .on("click", Msg.SetViewMode({ mode: isRaw ? "reader" : "raw" }))
                  .children(isRaw ? bookOpenIcon(h, 16) : icon(h, I.code, 16));
              })(),

        // Compact floating Navigation Popover (Book grid -> Chapter grid)
        model.openPanel === "chapter"
          ? (() => {
              const currentBookCode = model.currentChapter.split(".")[0] ?? "";
              const pickedBook = model.chapterPickerBook
                ? CHAPTERS_BY_BOOK_MAP.get(model.chapterPickerBook) ?? null
                : null;
              const renderBookGroup = (label: string, books: typeof CHAPTERS_BY_BOOK) =>
                h.div.key(`grp:${label}`).class("nav-testament-group").children(
                  h.div.class("nav-testament-label").children(label),
                  h.div.class("nav-book-grid").children(
                    ...books.map((bk) => {
                      const isCurrent = bk.code === currentBookCode;
                      const hasRead = bk.chapters.some((ch) => (readsByChapter.get(ch.ref)?.length ?? 0) > 0);
                      return h.button
                        .key(`bk:${bk.code}`)
                        .class("nav-book-btn", isCurrent && "is-active", hasRead && "is-read")
                        .attr("type", "button")
                        .attr(
                          "title",
                          bk.chapters.length === 1
                            ? `Jump to ${bk.name} 1`
                            : `${bk.name} (${bk.chapters.length} chapters)`,
                        )
                        .on(
                          "click",
                          bk.chapters.length === 1
                            ? Msg.SelectChapter({ chapter: bk.chapters[0].ref })
                            : Msg.PickChapterBook({ book: bk.code }),
                        )
                        .children(h.span.class("nav-book-btn-lbl").children(bk.name));
                    }),
                  ),
                );
              return h.div
                .class("popover-card nav-popover")
                .attr("role", "dialog")
                .attr("aria-label", pickedBook ? `Choose chapter in ${pickedBook.name}` : "Choose book")
                .children(
                  pickedBook
                    ? h.div.class("nav-pop-head").children(
                        h.button
                          .class("nav-back-btn")
                          .attr("type", "button")
                          .on("click", Msg.PickChapterBook({ book: null }))
                          .children(icon(h, I.arrowLeft, 13), "Books"),
                        h.span.class("nav-pop-title").children(pickedBook.name),
                        h.span.class("nav-pop-count").children(`${pickedBook.chapters.length} ch`),
                      )
                    : null,
                  pickedBook
                    ? h.div.class("nav-pop-list nav-pop-chapters").children(
                        h.div.class("nav-chap-grid").children(
                          ...pickedBook.chapters.map((ch) => {
                            const isRead = (readsByChapter.get(ch.ref)?.length ?? 0) > 0;
                            return h.button
                              .key(ch.ref)
                              .class(
                                "nav-chap-btn",
                                model.currentChapter === ch.ref && "is-active",
                                isRead && "is-read",
                              )
                              .attr("type", "button")
                              .attr("title", isRead ? `${humanRefLabel(ch.ref)} · read` : humanRefLabel(ch.ref))
                              .on("click", Msg.SelectChapter({ chapter: ch.ref }))
                              .children(String(ch.num));
                          }),
                        ),
                      )
                    : h.div.class("nav-pop-list nav-pop-books").children(
                        renderBookGroup("Old Testament", OT_BOOKS),
                        renderBookGroup("New Testament", NT_BOOKS),
                      ),
                  h.button
                    .class("nav-pop-foot")
                    .attr("type", "button")
                    .on("click", Msg.TogglePanel({ panel: "omni" }))
                    .children(
                      h.span.children("Jump to any verse or query"),
                      h.span.class("omni-kbd").children("⌘K"),
                    ),
                );
            })()
          : null,

        // Compact floating Study Controls Popover (replaces legacy sidebar)
        renderScriptDrawer(h, model, ws, tools, scriptState, () => renderSyncHistoryTab(h, model, tools)),

        // Compact floating Display Popover (4 clean segmented rows, live preview!)
        model.openPanel === "display"
          ? h.div
              .class("popover-card display-popover")
              .attr("role", "dialog")
              .attr("aria-label", "Reading display settings")
              .children(
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Translation"),
                  h.div.class("seg-ctrl").children(
                    ...(["BSB", "KJV"] as const).map((tr) =>
                      h.button
                        .key(`tr:${tr}`)
                        .class("seg-opt", model.translation === tr && "is-active")
                        .attr("type", "button")
                        .on("click", Msg.SetTranslation({ translation: tr }))
                        .children(tr),
                    ),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Layout"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.layout === "paragraph" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "paragraph" }))
                      .children(icon(h, I.prose, 12), "Prose"),
                    h.button
                      .class("seg-opt", model.layout === "vbv" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetLayout({ layout: "vbv" }))
                      .children(icon(h, I.layout, 12), "Verses"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Margins"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.marginNotes === "markers" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "markers" }))
                      .children("Markers"),
                    h.button
                      .class("seg-opt", model.marginNotes === "preview" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetMarginNotes({ mode: "preview" }))
                      .children("Preview"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Typeface"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", (model.font === "newsreader" || model.font === "literata") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "newsreader" }))
                      .children("Serif"),
                    h.button
                      .class("seg-opt", (model.font === "sans" || model.font === "mono") && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetFont({ font: "sans" }))
                      .children("Sans"),
                  ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Theme"),
                  h.div.class("seg-ctrl").children(
                    h.button
                      .class("seg-opt", model.theme === "paper" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "paper" }))
                      .children(icon(h, I.sun, 12), "Paper"),
                    h.button
                      .class("seg-opt", model.theme === "ink" && "is-active")
                      .attr("type", "button")
                      .on("click", Msg.SetTheme({ theme: "ink" }))
                      .children(icon(h, I.moon, 12), "Ink"),
                  ),
                ),
                model.currentChapter === "PSA.51"
                  ? h.div.class("disp-row").children(
                      h.span.class("disp-lbl").children("Numbering"),
                      h.div.class("seg-ctrl").children(
                        h.button
                          .class("seg-opt", model.viewV11n === "eng" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "eng" }))
                          .children("English"),
                        h.button
                          .class("seg-opt", model.viewV11n === "org" && "is-active")
                          .attr("type", "button")
                          .on("click", Msg.SetV11n({ v11n: "org" }))
                          .children("Hebrew +2"),
                      ),
                    )
                  : null,
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Author"),
                  h.div.class("disp-author-wrap").children(
                    h.input
                      .class("disp-author-input")
                      .attr("type", "text")
                      .attr("aria-label", "Author name")
                      .attr("spellcheck", "false")
                      .attr("autocomplete", "off")
                      .attr("placeholder", formatActorDisplay(activeHumanActor(model)))
                      .value(model.authorDraft)
                      .on("input", ({ value }) => Msg.AuthorDraftInput({ value }))
                      .on("blur", Msg.CommitAuthor())
                      .on("keydown", ({ key }) => (key === "Enter" ? Msg.CommitAuthor() : undefined)),
                  ),
                ),
                h.div.class("disp-row disp-sync-row").children(
                  h.span.class("disp-lbl").children("Sync"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .attr("title", "Live route.bible sync, automatic GitHub backup, and history log")
                    .on("click", Msg.OpenSyncPanel())
                    .children(
                      h.span.class("disp-sync-label").children(
                        model.accountUserId
                          ? model.accountStatus === "connected"
                            ? "Live"
                            : "Syncing…"
                          : model.obsFolderName
                            ? `${model.obsFolderName}/`
                            : "Sign in…",
                      ),
                    ),
                ),
                h.div.class("disp-row").children(
                  h.span.class("disp-lbl").children("Shortcuts"),
                  h.button
                    .class("disp-sync-btn")
                    .attr("type", "button")
                    .on("click", Msg.TogglePanel({ panel: "shortcuts" }))
                    .children(
                      icon(h, I.keyboard, 13),
                      h.span.class("disp-sync-label").children("Customize"),
                      (() => {
                        const k = formatShortcutCombo(resolveShortcutCombo("shortcuts", model.keybindings));
                        return k ? h.span.class("disp-kbd").children(k) : null;
                      })(),
                    ),
                ),
              )
          : null,
            )
        : null,

      // Transparent outside-click catcher for floating popovers (zero dimming of Scripture)
      model.openPanel === "chapter" ||
      model.openPanel === "display" ||
      model.openPanel === "script" ||
      model.openPanel === "scope" ||
      model.openPanel === "order"
        ? h.div.class("popover-backdrop").on("mousedown", Msg.ClosePanels())
        : null,

      // =====================================================================
      // LAYER 1 — CUSTOMIZABLE KEYBOARD SHORTCUTS MODAL (`?`)
      // =====================================================================
      model.openPanel === "shortcuts"
        ? (() => {
            const hasOverrides = Object.keys(model.keybindings).length > 0;
            return h.div
              .class("omni-backdrop")
              .on("mousedown", Msg.ClosePanels())
              .children(
                h.div
                  .class("shortcuts-modal")
                  .attr("role", "dialog")
                  .attr("aria-label", "Keyboard shortcuts")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("shortcuts-head").children(
                      h.div.class("shortcuts-head-text").children(
                        h.h2.class("shortcuts-title").children("Keyboard shortcuts"),
                        h.span.class("shortcuts-sub").children(
                          model.recordingShortcutId
                            ? "Press a new key combination · Backspace to unbind · Esc to cancel"
                            : "Click any keycap to rebind",
                        ),
                      ),
                      h.div.class("shortcuts-head-actions").children(
                        hasOverrides
                          ? h.button
                              .class("shortcuts-reset-btn")
                              .attr("type", "button")
                              .attr("title", "Reset all shortcuts to defaults")
                              .on("click", Msg.ResetShortcuts())
                              .children(icon(h, I.history, 13), "Reset")
                          : null,
                        h.button
                          .class("ico-pill")
                          .attr("type", "button")
                          .attr("aria-label", "Close shortcuts")
                          .attr("title", "Close shortcuts (Esc)")
                          .on("click", Msg.ClosePanels())
                          .children(icon(h, I.close, 15)),
                      ),
                    ),
                    h.div.class("shortcuts-body").children(
                      ...SHORTCUT_CATEGORIES.map((cat) => {
                        const cmds = SHORTCUT_COMMANDS.filter((c) => c.category === cat);
                        return h.div.key(`sc:${cat}`).class("shortcuts-group").children(
                          h.div.class("shortcuts-group-lbl").children(cat),
                          ...cmds.map((cmd) => {
                            const activeCombo = resolveShortcutCombo(cmd.id, model.keybindings);
                            const isRecording = model.recordingShortcutId === cmd.id;
                            const isCustomized = Object.prototype.hasOwnProperty.call(model.keybindings, cmd.id);
                            const formatted = formatShortcutCombo(activeCombo);
                            return h.div
                              .key(`sc:${cmd.id}`)
                              .class("shortcut-row", isRecording && "is-recording")
                              .children(
                                h.div.class("shortcut-info").children(
                                  h.span.class("shortcut-label").children(cmd.label),
                                  h.span.class("shortcut-desc").children(cmd.description),
                                ),
                                h.button
                                  .class(
                                    "shortcut-key-btn",
                                    isRecording && "is-recording",
                                    !formatted && !isRecording && "is-unbound",
                                    isCustomized && !isRecording && "is-custom",
                                  )
                                  .attr("type", "button")
                                  .attr(
                                    "title",
                                    isRecording
                                      ? "Press any key to assign, Backspace to clear, Esc to cancel"
                                      : "Click to customize shortcut",
                                  )
                                  .on("click", Msg.StartRecordShortcut({ id: cmd.id }))
                                  .children(isRecording ? "Press key…" : formatted || "Unbound"),
                              );
                          }),
                        );
                      }),
                    ),
                  ),
              );
          })()
        : null,

      // =====================================================================
      // LAYER 1 — FLOATING ⌘K OMNIBOX
      // =====================================================================
      renderOmniboxModal(h, model, ws, tools),

      // =====================================================================
      // LAYER 0 — REAL BOOK FLOWING PARAGRAPHS + INFINITE SCROLL
      // =====================================================================
      model.fileDropActive
        ? h.div.class("file-drop-scrim").children(
            h.div.class("file-drop-card").children(
              h.div.class("file-drop-title").children("Drop to read locally"),
              h.div.class("file-drop-sub").children(
                "Supports Logos (.html/.txt), Olive Tree (.csv), YouVersion, route.bible, Obsidian/Markdown, CSV, TSK, and .leaf — zero accounts required.",
              ),
            ),
          )
        : null,

      h.main.class("book-main").children(
        !model.welcomeDismissed &&
        !model.accountUserId &&
        PRESETS.some((p) => p.id === model.presetId)
          ? h.div.class("migration-ribbon").children(
              h.span.class("migration-ribbon-text").children(
                "Sample study · Drop a Logos, YouVersion, or Obsidian export anywhere to start locally",
              ),
              h.div.class("migration-ribbon-actions").children(
                h.button
                  .class("drop-pill is-active")
                  .attr("type", "button")
                  .on("click", Msg.AccountStartSignIn())
                  .children("Sign in with route.bible"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.ImportLeaf())
                  .children("Import study…"),
                h.button
                  .class("drop-pill")
                  .attr("type", "button")
                  .on("click", Msg.StartBlankStudy())
                  .children("Start blank"),
                h.button
                  .class("migration-dismiss-btn")
                  .attr("type", "button")
                  .attr("aria-label", "Dismiss sample study bar")
                  .on("click", Msg.DismissWelcome())
                  .children(icon(h, I.close, 13)),
              ),
            )
          : null,

        prevChap
          ? h.div
              .class("prev-chapter-wrap")
              .attr("data-pull-state", "idle")
              .children(
                h.button
                  .class("prev-chapter-btn")
                  .attr("type", "button")
                  .attr("title", `Pull down at top or click to load ${humanRefLabel(prevChap)}`)
                  .on("click", Msg.PrependPrevChapter())
                  .children(
                    h.span.class("prev-chapter-arrow").attr("aria-hidden", "true").children(icon(h, I.arrowUp, 13)),
                    h.span.class("prev-chapter-label-idle").children(humanRefLabel(prevChap)),
                    h.span.class("prev-chapter-label-ready").children(`Release for ${humanRefLabel(prevChap)}`),
                  ),
              )
          : null,

        ...model.visibleChapters.map((chapKey, chapIdx) => {
          const blocks = layoutForChapter(chapKey);
          const chapBookCode = chapKey.split(".")[0];
          const prevChapBookCode = chapIdx > 0 ? model.visibleChapters[chapIdx - 1].split(".")[0] : null;
          const isFirstChapOfBook = chapBookCode !== prevChapBookCode;
          const isNewBookBreak = chapIdx > 0 && isFirstChapOfBook;
          const chapBookNotes = bookNotesByBook.get(chapBookCode) ?? [];
          const visibleBookNotes = chapBookNotes.filter((n) => !isUnverifiedAi(n.blame));
          const chapReads = readsByChapter.get(chapKey) ?? [];
          const chapReadToday = chapReads.some((r) => r.date === todayIso);
          const chapNotes = chapterNotesByChapter.get(chapKey) ?? [];
          const visibleChapNotes = chapNotes.filter((n) => !isUnverifiedAi(n.blame));
          const hasPendingChapAi = chapNotes.some((n) => isUnverifiedAi(n.blame));
          const chapTotalNoteCount = ws.allNotes.filter((n) => {
            const p = parseRef(n.ref);
            return p !== null && p.chapter !== null && `${p.book}.${p.chapter}` === chapKey;
          }).length;

          return h.section
            .key(`sec:${chapKey}`)
            .class("chapter-section", isNewBookBreak && "is-new-book")
            .attr("data-chapter", chapKey)
            .children(
              h.div.class("chapter-head-row").children(
                h.h1
                  .class("chapter-heading", sel?.canonical === chapKey && "is-selected")
                  .attr("title", `Click to add or view chapter notes & read dates on ${humanRefLabel(chapKey)}`)
                  .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                  .children(
                    chapterDisplayTitle(chapKey, model.viewV11n),
                    hasPendingChapAi ? h.span.class("chap-ai-dot").children("·") : null,
                  ),
                chapIdx === 0 && prevChap
                  ? h.button
                      .class("chapter-meta-btn prev-chap-inline-btn")
                      .attr("type", "button")
                      .attr("title", `Load previous chapter (${humanRefLabel(prevChap)})`)
                      .on("click", Msg.PrependPrevChapter())
                      .children(icon(h, I.arrowUp, 12), humanRefLabel(prevChap))
                  : null,
                h.div.class("chapter-head-actions").children(
                  isFirstChapOfBook && visibleBookNotes.length > 0
                    ? h.button
                        .class("chapter-meta-btn", sel?.canonical === chapBookCode && "is-selected")
                        .attr("type", "button")
                        .attr(
                          "aria-label",
                          `${visibleBookNotes.length} book ${visibleBookNotes.length === 1 ? "note" : "notes"} on ${BOOK_BY_CODE.get(chapBookCode)?.name ?? chapBookCode}`,
                        )
                        .attr(
                          "title",
                          `View or edit ${visibleBookNotes.length} book ${visibleBookNotes.length === 1 ? "note" : "notes"} on ${BOOK_BY_CODE.get(chapBookCode)?.name ?? chapBookCode}`,
                        )
                        .on("click", Msg.SelectScopeRef({ ref: chapBookCode }))
                        .children(icon(h, I.note, 13), String(visibleBookNotes.length))
                    : null,
                  visibleChapNotes.length === 0 &&
                  blocks.length > 0 &&
                  model.dismissedChapterStarters.includes(chapKey)
                    ? h.button
                        .class("chapter-meta-btn")
                        .attr("type", "button")
                        .attr("aria-label", `Show key verse and echo for ${humanRefLabel(chapKey)}`)
                        .attr("title", `Show key verse & echo for ${humanRefLabel(chapKey)}`)
                        .on("click", Msg.RestoreChapterStarter({ chapter: chapKey }))
                        .children(icon(h, I.arrowsLeftRight, 13))
                    : null,
                  h.button
                    .class("chapter-meta-btn")
                    .attr("type", "button")
                    .attr("aria-label", `Engrave ${humanRefLabel(chapKey)}`)
                    .attr(
                      "title",
                      chapTotalNoteCount > 0
                        ? `Engrave all ${chapTotalNoteCount} ${chapTotalNoteCount === 1 ? "note" : "notes"} in ${humanRefLabel(chapKey)} as shareable image cards`
                        : `Engrave a passage from ${humanRefLabel(chapKey)} as a shareable image card`,
                    )
                    .on(
                      "click",
                      Msg.OpenEngraver({
                        mode: chapTotalNoteCount > 0 ? "chapter" : "passage",
                        chapter: chapKey,
                      }),
                    )
                    .children(icon(h, I.export, 13)),
                  h.button
                    .class("chapter-read-btn", chapReadToday && "is-done", chapReads.length > 0 && "has-reads")
                    .attr("type", "button")
                    .attr(
                      "aria-label",
                      chapReadToday
                        ? chapReads.length > 1
                          ? `${humanRefLabel(chapKey)} read today (${chapReads.length} times)`
                          : `${humanRefLabel(chapKey)} read today`
                        : chapReads.length > 0
                          ? `Mark ${humanRefLabel(chapKey)} read (${chapReads.length} previous)`
                          : `Mark ${humanRefLabel(chapKey)} read`,
                    )
                    .attr(
                      "title",
                      chapReads.length > 0
                        ? `Dates read: ${chapReads.map((r) => (r.plan ? `${r.date} (${r.plan})` : r.date)).join(", ")}`
                        : `Log today (${todayIso}) as read for ${humanRefLabel(chapKey)}`,
                    )
                    .on("click", Msg.MarkReadToday({ ref: chapKey }))
                    .children(
                      icon(h, I.check, 13),
                      chapReads.length > 0 ? `${chapReads.length}×` : null,
                    ),
                ),
              ),

              visibleChapNotes.length > 0
                ? h.div
                    .class("chapter-notes")
                    .on("click", Msg.SelectScopeRef({ ref: chapKey }))
                    .children(
                      ...visibleChapNotes.map((cn) =>
                        h.div.key(cn.id).class("chapter-note-item").children(renderInlineNote(h, cn.text, cn.tags, cn.computedTags)),
                      ),
                    )
                : blocks.length > 0 && !model.dismissedChapterStarters.includes(chapKey)
                  ? (() => {
                      const starters = getChapterNoteStarters(chapKey);
                      const activeStarter =
                        model.previewedStarter?.chapter === chapKey
                          ? starters.find((s) => s.id === model.previewedStarter?.starterId) ?? null
                          : null;
                      const keyStarter = starters.find((s) => s.kind === "key" && s.ref);
                      const crossStarter = starters.find(
                        (s) => (s.kind === "echo" || s.kind === "cross") && s.ref,
                      );
                      const activeRef = activeStarter?.ref;
                      const comparePair = activeStarter && activeRef
                        ? activeStarter.kind === "key"
                          ? crossStarter?.ref
                            ? {
                                anchorRef: activeRef,
                                targetRef: crossStarter.ref,
                                targetRole: crossStarter.badge,
                              }
                            : null
                          : {
                              anchorRef: keyStarter?.ref ?? chapKey,
                              targetRef: activeRef,
                              targetRole: activeStarter.badge,
                            }
                        : null;

                      return h.div
                        .key(`starter:${chapKey}`)
                        .class("chapter-note-starter")
                        .children(
                          h.div.class("chapter-starter-head").children(
                            h.span.class("chapter-starter-lead").children("No chapter notes yet"),
                            h.button
                              .class("chapter-starter-dismiss")
                              .attr("type", "button")
                              .attr("aria-label", `Hide note suggestions for ${humanRefLabel(chapKey)}`)
                              .attr("title", "Dismiss")
                              .on("click", Msg.DismissChapterStarter({ chapter: chapKey }))
                              .children(icon(h, I.close, 12)),
                          ),
                          h.div.class("chapter-starter-band").children(
                            h.div.class("chapter-starter-chips").children(
                              ...starters.map((st) => {
                                const isActive = activeStarter?.id === st.id;
                                return h.button
                                  .key(st.id)
                                  .class(
                                    "chapter-starter-chip",
                                    st.kind === "echo" && "is-echo",
                                    isActive && "is-active",
                                  )
                                  .attr("type", "button")
                                  .attr("aria-expanded", st.ref ? (isActive ? "true" : "false") : undefined)
                                  .attr(
                                    "title",
                                    st.ref
                                      ? `Preview ${st.label} (${st.badge})`
                                      : `Start a chapter note prefilled with: ${st.prefill}`,
                                  )
                                  .on(
                                    "click",
                                    st.ref
                                      ? Msg.PreviewChapterStarter({
                                          chapter: chapKey,
                                          starterId: st.id,
                                          ref: st.ref,
                                        })
                                      : Msg.StartChapterNote({ ref: chapKey, prefill: st.prefill }),
                                  )
                                  .children(
                                    h.span.class("chapter-starter-badge").children(st.badge),
                                    h.span.class("chapter-starter-label").children(st.label),
                                  );
                              }),
                            ),
                            activeStarter && activeRef
                              ? (() => {
                                  const allVerses = expandRefToVerses(activeRef);
                                  const slice = allVerses.slice(0, 4);
                                  const loaded = slice
                                    .map((vr) => VERSE_BY_REF.get(vr))
                                    .filter((v): v is VerseEntry => v !== undefined);
                                  const truncated = allVerses.length > 4;
                                  const parsed = parseRef(activeRef);
                                  const targetChap = parsed ? `${parsed.book}.${parsed.chapter ?? 1}` : "";
                                  const loading =
                                    loaded.length === 0 && targetChap !== "" && !isChapterHydrated(targetChap);
                                  return h.div.class("chapter-starter-preview").children(
                                    h.div.class("chapter-starter-preview-head").children(
                                      h.div.class("chapter-starter-preview-meta").children(
                                        h.span.class("chapter-starter-preview-ref").children(activeStarter.label),
                                        h.span.class("chapter-starter-preview-role").children(activeStarter.badge),
                                      ),
                                      h.span.class("chapter-starter-preview-tr").children(model.translation),
                                    ),
                                    loading
                                      ? h.p.class("chapter-starter-preview-loading").children(`Loading ${activeStarter.label}…`)
                                      : loaded.length > 0
                                        ? h.p.class("chapter-starter-preview-text").children(
                                            ...loaded.flatMap((v, idx) => [
                                              ...(idx > 0 ? [h.text(" ")] : []),
                                              h.sup.class("chapter-starter-vnum").children(String(v.verse)),
                                              h.text(v.text[model.translation]),
                                            ]),
                                            ...(truncated ? [h.text(" …")] : []),
                                          )
                                        : h.p.class("chapter-starter-preview-loading").children("Verse text unavailable."),
                                    h.div.class("chapter-starter-preview-actions").children(
                                      h.button
                                        .class("chapter-starter-btn is-primary")
                                        .attr("type", "button")
                                        .on(
                                          "click",
                                          Msg.StartChapterNote({
                                            ref: activeStarter.kind === "key" ? activeRef : chapKey,
                                            prefill: activeStarter.prefill,
                                          }),
                                        )
                                        .children(icon(h, I.note, 12), "Start note"),
                                      comparePair
                                        ? h.button
                                            .class("chapter-starter-btn")
                                            .attr("type", "button")
                                            .attr(
                                              "title",
                                              `Compare ${humanRefLabel(comparePair.anchorRef)} and ${humanRefLabel(comparePair.targetRef)}`,
                                            )
                                            .on(
                                              "click",
                                              Msg.OpenStarterCompare({
                                                chapterRef: activeStarter.kind === "key" ? activeRef : chapKey,
                                                anchorRef: comparePair.anchorRef,
                                                targetRef: comparePair.targetRef,
                                                targetRole: comparePair.targetRole,
                                                prefill: activeStarter.prefill,
                                              }),
                                            )
                                            .children(icon(h, I.arrowsLeftRight, 12), "Compare")
                                        : null,
                                      h.button
                                        .class("chapter-starter-btn is-icon")
                                        .attr("type", "button")
                                        .attr("aria-label", `Open ${activeStarter.label} in reader`)
                                        .attr("title", `Open ${activeStarter.label} in reader`)
                                        .on("click", Msg.JumpToRef({ ref: activeRef }))
                                        .children(icon(h, I.arrowUpRight, 12)),
                                    ),
                                  );
                                })()
                              : null,
                          ),
                        );
                    })()
                  : null,

              blocks.length === 0 && !isChapterHydrated(chapKey)
                ? h.p.class("chapter-loading").children(`Loading ${humanRefLabel(chapKey)}…`)
                : null,

              ...blocks.map((block, bIdx) => {
                if (block.kind === "heading") {
                  return h.h2.key(`h:${chapKey}:${bIdx}`).class("section-heading").children(block.text);
                }

                // Collect verified sidenotes for this paragraph, grouped by anchor verse
                const paraSideNotes: Array<{
                  ref: string;
                  verseLabel: string;
                  notes: NoteArtifact[];
                }> = [];
                const sideNotesByRef = new Map<
                  string,
                  { ref: string; verseLabel: string; notes: NoteArtifact[] }
                >();
                const seenNoteIds = new Set<string>();
                for (const vr of block.verses) {
                  const v = VERSE_BY_REF.get(vr);
                  if (!v) continue;
                  for (const n of notesByVerse.get(vr) ?? []) {
                    if (isUnverifiedAi(n.blame) || seenNoteIds.has(n.id)) continue;
                    // Anchor sidenote on the first verse of its range
                    if (expandRefToVerses(n.ref)[0] !== vr) continue;
                    seenNoteIds.add(n.id);
                    let group = sideNotesByRef.get(vr);
                    if (!group) {
                      group = {
                        ref: vr,
                        verseLabel: displayVerseNumber(v, model.viewV11n).label,
                        notes: [],
                      };
                      sideNotesByRef.set(vr, group);
                      paraSideNotes.push(group);
                    }
                    group.notes.push(n);
                  }
                }

                return h.div
                  .key(`p:${chapKey}:${bIdx}`)
                  .class("para-row", block.poetry && "is-poetry", model.layout === "vbv" && "is-vbv")
                  .children(
                    h.p.class("bible-para").children(
                      ...block.verses.flatMap((vr, vIdx) => {
                        const v = VERSE_BY_REF.get(vr);
                        if (!v) return [];
                        const vMarks = marksByVerse.get(vr) ?? [];
                        const staticMarks = vMarks.filter((m) => !m.ruleName);
                        const ruleMarks = vMarks.filter((m) => m.ruleName);
                        const vNotes = notesByVerse.get(vr) ?? [];
                        const vXrefs = xrefsByVerse.get(vr) ?? [];
                        const hasVerifiedMargin =
                          vNotes.some((n) => !isUnverifiedAi(n.blame)) ||
                          vXrefs.some((x) => !isUnverifiedAi(x.blame));
                        const hasPendingAi =
                          vNotes.some((n) => isUnverifiedAi(n.blame)) ||
                          vXrefs.some((x) => isUnverifiedAi(x.blame));
                        const isSelected = selectedSet.has(vr);
                        const numDisp = displayVerseNumber(v, model.viewV11n);

                        const node = h.span
                          .key(vr)
                          .ref(VerseRef.at(vr))
                          .class("v-inline", isSelected && "is-selected")
                          .on("pointerdown", ({ shift, button, pointerType }) =>
                            pointerType === "touch" || button !== 0
                              ? undefined
                              : Msg.VersePointerDown({ ref: vr, shift }),
                          )
                          .on("pointerenter", ({ pointerType }) =>
                            pointerType === "touch" ? undefined : Msg.VersePointerEnter({ ref: vr }),
                          )
                          .on("click", ({ pointerType }) => {
                            if (pointerType !== "touch") return undefined;
                            if (
                              model.selAnchor === vr &&
                              model.selFocus === vr &&
                              !model.editingNoteStart &&
                              !model.inlineDraft
                            ) {
                              return Msg.ClearSelection();
                            }
                            return Msg.OpenVerseDock({ ref: vr });
                          })
                          .children(
                            h.sup
                              .class(
                                "v-sup",
                                numDisp.shifted && "is-shifted",
                                hasVerifiedMargin && "has-note",
                                hasPendingAi && "has-ai",
                              )
                              .attr(
                                "title",
                                numDisp.note ??
                                  (hasVerifiedMargin
                                    ? `${humanRefLabel(vr)} — click to view notes & cross-references`
                                    : humanRefLabel(vr)),
                              )
                              .children(numDisp.label),
                            renderInlineVerseText(h, v, model.translation, staticMarks, ruleMarks),
                          );

                        return vIdx < block.verses.length - 1 ? [node, h.text(" ")] : [node];
                      }),
                    ),

                    // Quiet wide-margin sidenotes (desktop only, never breaks Scripture flow!)
                    paraSideNotes.length > 0
                      ? h.aside.class("wide-margin").children(
                          ...paraSideNotes.map(({ ref, verseLabel, notes }) => {
                            const isToggled = toggledMarginSet.has(ref);
                            const isPreviewMode = model.marginNotes === "preview";
                            const isExpanded = isPreviewMode && !isToggled;
                            const noteCountLabel =
                              notes.length > 1 ? `${notes.length} notes` : "note";
                              return h.div
                                .key(`sn:${ref}`)
                                .class("sidenote", isExpanded ? "is-open" : "is-collapsed")
                                .children(
                                  h.div.class("sidenote-head").children(
                                    h.button
                                      .class("sidenote-toggle")
                                      .attr("type", "button")
                                      .attr("aria-label", `Open margin ${noteCountLabel} for verse ${verseLabel}`)
                                      .attr("title", `Open ${noteCountLabel} on v. ${verseLabel}`)
                                      .on("click", Msg.OpenVerseDock({ ref }))
                                      .children(
                                        icon(h, I.note, 12),
                                        h.span.class("sn-num").children(verseLabel),
                                        notes.length > 1
                                          ? h.span.class("sn-count").children(`· ${notes.length}`)
                                          : null,
                                      ),
                                  ),
                                isExpanded
                                  ? h.div
                                      .class("sidenote-body")
                                      .attr("role", "button")
                                      .attr("tabindex", "0")
                                      .attr("title", `Open ${noteCountLabel} on v. ${verseLabel}`)
                                      .on("click", Msg.OpenVerseDock({ ref }))
                                      .on(
                                        "keydown",
                                        ({ key }) =>
                                          key === "Enter" || key === " "
                                            ? Msg.OpenVerseDock({ ref })
                                            : undefined,
                                        { preventDefault: true },
                                      )
                                      .children(
                                        ...notes.map((note) =>
                                          h.div
                                            .key(`sn-item:${note.id}`)
                                            .class("sidenote-item")
                                              .children(
                                                renderInlineNote(
                                                  h,
                                                  note.text,
                                                  note.tags,
                                                  note.computedTags,
                                                ),
                                              ),
                                          ),
                                        )
                                    : null,
                                );
                          }),
                        )
                      : null,
                  );
              }),
            );
        }),

        // Infinite Scroll bottom sentinel (loads next chapter on scroll or click)
        nextChap
          ? h.div
              .key(`sentinel:${lastVisible}`)
              .class("scroll-sentinel")
              .children(
                h.button
                  .class("prev-chapter-btn")
                  .attr("type", "button")
                  .on("click", Msg.AppendNextChapter())
                  .children(humanRefLabel(nextChap), icon(h, I.arrowDown, 13)),
              )
          : h.div.class("scroll-end").children("End of loaded passages · Press ⌘K to jump anywhere"),
      ),


      // =====================================================================
      // LAYER 0B — FULL-PAGE RAW .LEAF MODE (alternates cleanly with Reader)
      // =====================================================================
      renderRawWorkspace(h, model, tools, scriptState),

      // =====================================================================
      // LAYER 1 — UNIFIED FOCUSED PASSAGE MODAL (Study + Side-by-Side Compare)
      // =====================================================================
      renderPassageModal(h, model, ws, tools, sel, todayIso),

      // =====================================================================
      // READ-ONLY SHARE LINK MODAL (`/s#v1.<payload>`)
      // =====================================================================
      model.shareModalOpen
        ? (() => {
            const chapterLabel = humanRefLabel(model.currentChapter);
            const bookCode = parseRef(model.currentChapter)?.book ?? "";
            const bookLabel = BOOK_BY_CODE.get(bookCode)?.name ?? (bookCode || "Book");
            const sizeKb =
              model.shareHashChars > 0 ? `${(model.shareHashChars / 1024).toFixed(1)} KB link` : "";
            const canCopy = Boolean(model.shareUrl && !model.shareTooLarge && !model.shareBuilding);
            const scopeItems: ReadonlyArray<{ id: ShareScopeKind; label: string }> = [
              { id: "full", label: "Full study" },
              { id: "chapter", label: chapterLabel },
              { id: "book", label: bookLabel },
              { id: "query", label: "Query" },
            ];
            return h.div
              .class("share-backdrop")
              .on("mousedown", Msg.CloseShareModal())
              .children(
                h.div
                  .class("share-modal")
                  .attr("role", "dialog")
                  .attr("aria-modal", "true")
                  .attr("aria-label", "Share read-only link")
                  .on("mousedown", Msg.Noop())
                  .children(
                    h.div.class("share-modal-head").children(
                      h.div.class("share-modal-title-group").children(
                        h.h2.class("share-modal-title").children("Share read-only link"),
                        h.p.class("share-modal-sub").children(
                          "Self-contained /s#v1. link for a full study, book, or query slice with Pretty / Raw .leaf toggle.",
                        ),
                      ),
                      h.button
                        .class("nav-ico-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Close share dialog")
                        .on("click", Msg.CloseShareModal())
                        .children(icon(h, I.close, 16)),
                    ),
                    h.div
                      .class("share-scope-seg")
                      .attr("role", "group")
                      .attr("aria-label", "Share scope")
                      .children(
                        ...scopeItems.map((item) =>
                          h.button
                            .key(`ss:${item.id}`)
                            .class("share-scope-btn", model.shareScope === item.id && "is-active")
                            .attr("type", "button")
                            .attr("aria-pressed", model.shareScope === item.id ? "true" : "false")
                            .on("click", Msg.SetShareScope({ scope: item.id }))
                            .children(item.label),
                        ),
                      ),
                    model.shareScope === "query"
                      ? h.div.class("share-field").children(
                          h.label.class("share-label").attr("for", "share-query-input").children("Subsection query"),
                          h.input
                            .class("share-input")
                            .attr("id", "share-query-input")
                            .attr("type", "text")
                            .attr("spellcheck", "false")
                            .attr(
                              "placeholder",
                              'Romans 8, #justification, verses where text ~ "grace", or strongs = G4151',
                            )
                            .value(model.shareQuery)
                            .on("input", ({ value }) => Msg.SetShareQuery({ value })),
                        )
                      : null,
                    h.div.class("share-field").children(
                      h.label.class("share-label").attr("for", "share-title-input").children("Preview title"),
                      h.input
                        .class("share-input")
                        .attr("id", "share-title-input")
                        .attr("type", "text")
                        .attr("placeholder", "Title shown to the reader")
                        .value(model.shareTitle)
                        .on("input", ({ value }) => Msg.SetShareTitle({ value })),
                    ),
                    model.shareError
                      ? h.div.class("share-status is-err").attr("role", "alert").children(model.shareError)
                      : model.shareTooLarge
                        ? h.div.class("share-status is-err").children(
                            h.span.children(
                              `This selection (${sizeKb}) is too large for a URL link. Narrow with a chapter, book, or query — or download Printable HTML.`,
                            ),
                            h.button
                              .class("drop-pill")
                              .attr("type", "button")
                              .on("click", Msg.ExportHtml())
                              .children("Download .html"),
                          )
                        : h.div.class("share-status").children(
                            h.span.class("share-status-meta").children(
                              model.shareBuilding
                                ? "Preparing read-only link…"
                                : `${model.shareSummary}${sizeKb ? ` · ${sizeKb}` : ""}`,
                            ),
                            model.sharePreviewLeaf
                              ? h.button
                                  .class("share-preview-toggle")
                                  .attr("type", "button")
                                  .attr("aria-expanded", model.sharePreviewOpen ? "true" : "false")
                                  .on("click", Msg.ToggleSharePreview())
                                  .children(model.sharePreviewOpen ? "Hide .leaf" : "Inspect .leaf")
                              : null,
                          ),
                    model.sharePreviewOpen && model.sharePreviewLeaf
                      ? h.pre.class("share-raw-preview").children(model.sharePreviewLeaf)
                      : null,
                    !ws.allNotes.some((n) => {
                      const p = parseRef(n.ref);
                      return p !== null && p.chapter !== null && `${p.book}.${p.chapter}` === model.currentChapter;
                    })
                      ? h.button
                          .class("engrave-start-notes-cta")
                          .attr("type", "button")
                          .on(
                            "click",
                            Msg.StartChapterNote({ ref: model.currentChapter, prefill: "" }),
                          )
                          .children(
                            h.span.class("engrave-cta-left").children(
                              icon(h, I.note, 13),
                              `Start notes on ${humanRefLabel(model.currentChapter)}`,
                            ),
                            icon(h, I.chevRight, 12),
                          )
                      : null,
                    h.div.class("share-modal-actions").children(
                      h.button
                        .class("share-cta-primary")
                        .attr("type", "button")
                        .attr("disabled", canCopy ? undefined : "true")
                        .on("click", Msg.CopyShareLink())
                        .children(
                          icon(h, model.shareCopied ? I.check : I.copy, 13),
                          model.shareCopied ? "Link copied" : "Copy share link",
                        ),
                      h.button
                        .class("share-cta-secondary")
                        .attr("type", "button")
                        .attr("disabled", canCopy ? undefined : "true")
                        .on("click", Msg.OpenSharePreview())
                        .children("Open preview", icon(h, I.arrowUpRight, 13)),
                    ),
                  ),
              );
          })()
        : null,

      // =====================================================================
      // INLINE TYPOGRAPHIC WASHI NOTE ENGRAVER STUDIO
      // =====================================================================
      renderEngraverModal(h, model, ws),
    );
  },
});
