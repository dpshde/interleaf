/**
 * Interleaf Graph View — Optional extra UI view mounted on `/graph`.
 *
 * Visualizes:
 *   1. Cross-references (`xref`, `chain`, inline `[[REF]]`) via Mermaid `flowchart` + `pele`
 *   2. Version history (`SavedCommit[]`) via Mermaid `gitGraph` + `pele`
 *
 * Pure UI extension: reads parsed `.leaf` + saved commits via `storage.ts`,
 * memoizes derived graphs/diffs, lazily hydrates Scripture verses, and exports
 * plain open formats (Mermaid / pele.run, JSON Canvas `.canvas`, Git `.bundle`).
 */

import { register, render } from "pele/core";
import flowchart from "pele/diagrams/flowchart";
import gitGraph from "pele/diagrams/gitGraph";
import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef, readerHrefForRef, splitTextWithAtRefs, type Translation } from "../core/bible";
import { buildDiffHunks, styleLeafDiffLine, type DiffLine } from "../core/diff";
import {
  fetchRemoteCommitLog,
  fetchRemoteFileAtRef,
  normalizeRepoFilePath,
  type GitHubSyncConfig,
} from "../core/github-sync";
import {
  loadCachedRemoteSnapshot,
  loadIdbVault,
  saveCachedRemoteSnapshot,
  saveIdbGitHubConfig,
} from "../core/idb-store";
import { parseDocument, type MarkArtifact, type ParsedDocument } from "../core/parser";
import { resolveCommitMessage } from "../core/workspace";
import { PRESETS } from "../core/presets";
import { loadFullBsbCorpus, loadKjvTranslation } from "../demo-provider";
import {
  copyTextToClipboard,
  downloadBlobFile,
  exportGitBundleFile,
  loadSavedWorkspace,
  saveWorkspacePatch,
  type SavedCommit,
  type SavedOverlayLayer,
  type SavedWorkspace,
} from "../storage";
import {
  buildHistoryGraph,
  buildXrefGraph,
  classifyBlame,
  emitHistoryMermaid,
  emitXrefJsonCanvas,
  emitXrefMermaid,
  lookupPassageVerses,
  pickDefaultXrefNodeId,
  refToNodeId,
  type GraphDirection,
  type HistoryCommitNode,
  type HistoryGraph,
  type HopScope,
  type ProvenanceFilter,
  type XrefGraph,
  type XrefGraphNode,
} from "./graph-model";
import "./graph-view.css";

register(flowchart, gitGraph);

type ViewTab = "xrefs" | "history";

interface ViewState {
  tab: ViewTab;
  sourceId: string;
  theme: "paper" | "ink";
  translation: Translation;
  direction: GraphDirection;
  provenance: ProvenanceFilter;
  hopScope: HopScope;
  selectedNodeId: string | null;
  selectedCommitId: string | null;
  showMermaidDrawer: boolean;
  showFullSnapshot: boolean;
  commitDraft: string;
  savedWorkspace: Partial<SavedWorkspace> | null;
  githubConfig: GitHubSyncConfig | null;
  githubCommits: readonly SavedCommit[];
  githubLoading: boolean;
  historySource: "local" | "github";
  userPickedHistorySource: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(className: string, label: string, onClick: () => void, title?: string): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  if (title) b.title = title;
  b.onclick = onClick;
  return b;
}

function svgIcon(pathD: string, size = 14): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

function appendTextWithAtRefs(
  parent: HTMLElement,
  text: string,
  onGraphRefClick?: (canonicalRef: string) => boolean,
): void {
  const wikiRe = /\[\[([^\]]+)\]\]/g;
  let lastIdx = 0;

  const appendPlainWithAt = (chunk: string) => {
    for (const part of splitTextWithAtRefs(chunk)) {
      if (part.kind === "text") {
        parent.append(document.createTextNode(part.text));
      } else {
        const a = el("a", "gp-inline-ref", part.text);
        a.href = readerHrefForRef(part.canonical);
        a.title = `Open ${humanRefLabel(part.canonical)} in Reader`;
        if (onGraphRefClick) {
          a.onclick = (e) => {
            if (onGraphRefClick(part.canonical)) e.preventDefault();
          };
        }
        parent.append(a);
      }
    }
  };

  for (const m of text.matchAll(wikiRe)) {
    const start = m.index ?? 0;
    if (start > lastIdx) appendPlainWithAt(text.slice(lastIdx, start));
    const parsed = parseRef(m[1].trim());
    if (parsed) {
      const a = el("a", "gp-inline-ref", humanRefLabel(parsed.canonical));
      a.href = readerHrefForRef(parsed.canonical);
      a.title = `${parsed.canonical} — jump to passage`;
      if (onGraphRefClick) {
        a.onclick = (e) => {
          if (onGraphRefClick(parsed.canonical)) e.preventDefault();
        };
      }
      parent.append(a);
    } else {
      parent.append(document.createTextNode(m[0]));
    }
    lastIdx = start + m[0].length;
  }
  if (lastIdx < text.length) appendPlainWithAt(text.slice(lastIdx));
}

function appendVerseWithMarks(
  parent: HTMLElement,
  text: string,
  marks: readonly MarkArtifact[],
  matchedMarkIds: Set<string>,
): void {
  const lower = text.toLowerCase();
  const spans: { start: number; end: number; mark: MarkArtifact }[] = [];
  for (const m of marks) {
    if (!m.quote) continue;
    const idx = lower.indexOf(m.quote.toLowerCase());
    if (idx === -1) continue;
    spans.push({ start: idx, end: idx + m.quote.length, mark: m });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);

  let cursor = 0;
  for (const s of spans) {
    if (s.start < cursor) continue;
    if (s.start > cursor) parent.append(document.createTextNode(text.slice(cursor, s.start)));
    const markEl = el("mark", `gp-mark-quote gp-mark-${s.mark.style}`, text.slice(s.start, s.end));
    const tagStr = s.mark.tags.length > 0 ? `${s.mark.tags.join(" ")} · ` : "";
    markEl.title = `${tagStr}${formatActorDisplay(s.mark.blame.by)}`;
    parent.append(markEl);
    matchedMarkIds.add(s.mark.id);
    cursor = s.end;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

function appendFormattedNote(
  parent: HTMLElement,
  text: string,
  onGraphRefClick?: (canonicalRef: string) => boolean,
): void {
  const lines = text.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  const allBullets = lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));
  if (allBullets) {
    const ul = el("ul", "gp-note-list");
    for (const line of lines) {
      const li = el("li");
      appendTextWithAtRefs(li, line.replace(/^\s*[-*•]\s+/, ""), onGraphRefClick);
      ul.append(li);
    }
    parent.append(ul);
    return;
  }
  for (const line of lines) {
    const p = el("p", "gp-note-para");
    appendTextWithAtRefs(p, line.trim(), onGraphRefClick);
    parent.append(p);
  }
}

function formatCommitTime(sec: number | null): string {
  if (sec === null) return "working tree";
  try {
    return new Date(sec * 1000).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return String(sec);
  }
}

export function mountGraphView(root: HTMLElement): void {
  const params = new URLSearchParams(window.location.search);
  const saved = loadSavedWorkspace();
  const matchedPreset = params.get("preset") ? PRESETS.find((p) => p.id === params.get("preset")) : null;

  const state: ViewState = {
    tab: params.get("tab") === "history" ? "history" : "xrefs",
    sourceId: matchedPreset ? matchedPreset.id : saved?.source?.trim() ? "workspace" : PRESETS[0].id,
    theme: saved?.theme === "ink" ? "ink" : "paper",
    translation: saved?.translation === "KJV" ? "KJV" : "BSB",
    direction: "LR",
    provenance: "all",
    hopScope: "all",
    selectedNodeId: params.get("ref") ? refToNodeId(params.get("ref")!) : null,
    selectedCommitId: null,
    showMermaidDrawer: false,
    showFullSnapshot: false,
    commitDraft: "",
    savedWorkspace: saved,
    githubConfig: null,
    githubCommits: [],
    githubLoading: false,
    historySource: "local",
    userPickedHistorySource: false,
  };

  // Memoization caches so clicking nodes/commits is O(1)
  let cachedDocSrc = "";
  let cachedDoc: ParsedDocument | null = null;
  let cachedXrefKey = "";
  let cachedXrefGraph: XrefGraph | null = null;
  let cachedHistKey = "";
  let cachedHistGraph: HistoryGraph | null = null;
  let lastGraphRenderKey = "";

  // Pan & zoom canvas state
  let panX = 0;
  let panY = 0;
  let scale = 1;
  let naturalW = 0;
  let naturalH = 0;
  let userAdjustedView = false;
  let toastTimer: number | null = null;
  let toastEl: HTMLDivElement | null = null;
  let zoomReadoutEl: HTMLButtonElement | null = null;
  let dirBtnEl: HTMLButtonElement | null = null;

  const shell = el("div", `gp-shell theme-${state.theme}`);
  const topbar = el("header", "gp-topbar");
  const main = el("main", "gp-main");
  const canvasCol = el("section", "gp-canvas-col");
  const toolbar = el("div", "gp-toolbar");
  const stageWrap = el("div", "gp-stage-wrap");
  const stageViewport = el("div", "gp-stage-viewport");
  const stageCanvas = el("div", "gp-stage-canvas");
  stageViewport.appendChild(stageCanvas);
  const zoomControls = el("div", "gp-zoom-controls");
  const footerBar = el("div", "gp-footer-bar");
  const mermaidDrawer = el("div", "gp-mermaid-drawer");
  const inspector = el("aside", "gp-inspector");

  stageWrap.append(stageViewport, zoomControls);
  canvasCol.append(toolbar, stageWrap, footerBar, mermaidDrawer);
  main.append(canvasCol, inspector);
  shell.append(topbar, main);
  root.innerHTML = "";
  root.appendChild(shell);

  const patchWorkspace = (patch: Partial<SavedWorkspace>) => {
    state.savedWorkspace = saveWorkspacePatch(patch, PRESETS[0].source, PRESETS[0].chapter, state.savedWorkspace);
  };

  let githubHistoryStarted = false;
  const ensureGitHubHistoryHydrated = () => {
    const cfg = state.githubConfig;
    if (!cfg || githubHistoryStarted) return;
    githubHistoryStarted = true;
    state.githubLoading = true;
    if (state.tab === "history") renderToolbar(getActiveSourceData());

    void (async () => {
      try {
        const log = await fetchRemoteCommitLog(cfg);
        let activeCfg = log.config;
        const recent = log.commits.slice(0, 12);
        const pathNorm = normalizeRepoFilePath(activeCfg.path);
        const loaded = await Promise.all(
          recent.map(async (c): Promise<SavedCommit | null> => {
            const key = `${activeCfg.owner}/${activeCfg.repo}@${c.sha}:${pathNorm}`;
            let text = await loadCachedRemoteSnapshot(key);
            if (text === null) {
              const fetched = await fetchRemoteFileAtRef(activeCfg, c.sha).catch(() => null);
              if (fetched) {
                activeCfg = fetched.config;
                text = fetched.content;
                if (text !== null) void saveCachedRemoteSnapshot(key, text);
              }
            }
            if (text === null) return null;
            return {
              id: `gh:${c.shortSha}`,
              message: c.message,
              timestampSec: c.timestampSec,
              source: text,
              layers: [],
            };
          }),
        );
        if (activeCfg !== cfg) {
          state.githubConfig = activeCfg;
          void saveIdbGitHubConfig(activeCfg);
        }
        const chronological = loaded.filter((c): c is SavedCommit => c !== null).reverse();
        state.githubCommits = chronological;
        state.githubLoading = false;
        if (chronological.length > 0 && !state.userPickedHistorySource) {
          state.historySource = "github";
          state.selectedCommitId = null;
        }
        if (state.tab === "history") renderAll();
      } catch {
        state.githubLoading = false;
        if (state.tab === "history") renderToolbar(getActiveSourceData());
      }
    })();
  };

  const showToast = (msg: string) => {
    if (!toastEl) {
      toastEl = el("div", "gp-toast");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.display = "block";
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      if (toastEl) toastEl.style.display = "none";
    }, 2400);
  };

  const applyTransform = () => {
    stageCanvas.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    stageWrap.style.backgroundPosition = `${panX.toFixed(1)}px ${panY.toFixed(1)}px`;
    if (zoomReadoutEl) zoomReadoutEl.textContent = `${Math.round(scale * 100)}%`;
  };

  const fitCanvas = () => {
    const rect = stageViewport.getBoundingClientRect();
    const vw = rect.width || 800;
    const vh = rect.height || 520;
    const pad = 28;
    if (naturalW > 0 && naturalH > 0) {
      scale = Math.max(0.25, Math.min(4, Math.min((vw - pad * 2) / naturalW, (vh - pad * 2) / naturalH, 1.2)));
      panX = (vw - naturalW * scale) / 2;
      panY = (vh - naturalH * scale) / 2;
    } else {
      scale = 1;
      panX = pad;
      panY = pad;
    }
    userAdjustedView = false;
    applyTransform();
  };

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const rect = stageViewport.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : (rect.width || 800) / 2;
    const cy = clientY !== undefined ? clientY - rect.top : (rect.height || 520) / 2;
    const nextScale = Math.max(0.2, Math.min(4.5, scale * factor));
    const ratio = nextScale / scale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    userAdjustedView = true;
    applyTransform();
  };

  const getActiveSourceData = (): {
    source: string;
    layers: readonly SavedOverlayLayer[];
    commits: readonly SavedCommit[];
    isWorkspace: boolean;
  } => {
    if (state.sourceId === "workspace" && state.savedWorkspace?.source) {
      const useGitHub = state.historySource === "github" && state.githubCommits.length > 0;
      return {
        source: state.savedWorkspace.source,
        layers: state.savedWorkspace.layers ?? [],
        commits: useGitHub ? state.githubCommits : (state.savedWorkspace.commits ?? []),
        isWorkspace: true,
      };
    }
    const preset = PRESETS.find((p) => p.id === state.sourceId) ?? PRESETS[0];
    return { source: preset.source, layers: [], commits: [], isWorkspace: false };
  };

  const getParsedDoc = (source: string): ParsedDocument => {
    if (cachedDoc && cachedDocSrc === source) return cachedDoc;
    cachedDocSrc = source;
    cachedDoc = parseDocument(source);
    return cachedDoc;
  };

  const getXrefGraph = (source: string): XrefGraph => {
    const focus = state.hopScope === "all" ? "" : (state.selectedNodeId ?? "");
    const key = `${source.length}|${source.slice(0, 64)}|${state.provenance}|${state.hopScope}|${focus}`;
    if (cachedXrefGraph && cachedXrefKey === key && cachedDocSrc === source) return cachedXrefGraph;
    const g = buildXrefGraph(getParsedDoc(source), {
      provenance: state.provenance,
      focusNodeId: state.selectedNodeId,
      hopScope: state.hopScope,
    });
    cachedXrefKey = key;
    cachedXrefGraph = g;
    return g;
  };

  const getHistoryGraph = (data: ReturnType<typeof getActiveSourceData>): HistoryGraph => {
    const key = `${data.source.length}|${data.commits.map((c) => c.id).join(",")}|${data.layers.length}`;
    if (cachedHistGraph && cachedHistKey === key) return cachedHistGraph;
    const g = buildHistoryGraph(data.commits, data.source, data.layers);
    cachedHistKey = key;
    cachedHistGraph = g;
    return g;
  };

  const getMermaidSource = (data: ReturnType<typeof getActiveSourceData>): string => {
    if (state.tab === "xrefs") {
      return emitXrefMermaid(getXrefGraph(data.source), {
        direction: state.direction,
        groupByBook: true,
        selectedNodeId: state.selectedNodeId,
      });
    }
    return emitHistoryMermaid(getHistoryGraph(data), {
      direction: state.direction,
      selectedCommitId: state.selectedCommitId,
    });
  };

  const ensureValidSelection = (data: ReturnType<typeof getActiveSourceData>) => {
    if (state.tab === "xrefs") {
      const g = getXrefGraph(data.source);
      if (!state.selectedNodeId || !g.nodeById.has(state.selectedNodeId)) {
        state.selectedNodeId = pickDefaultXrefNodeId(g, state.translation);
      }
    } else {
      const h = getHistoryGraph(data);
      if (!state.selectedCommitId || !h.commitById.has(state.selectedCommitId)) {
        state.selectedCommitId = h.commits[h.commits.length - 1]?.commitId ?? null;
      }
    }
  };

  const syncSelectionClassesInSvg = () => {
    const svg = stageCanvas.querySelector("svg.pele");
    if (!svg) return;
    if (state.tab === "xrefs") {
      svg.querySelectorAll(".pele-node").forEach((n) => {
        n.classList.toggle("is-selected", n.getAttribute("data-id") === state.selectedNodeId);
      });
    } else {
      svg.querySelectorAll(".pele-commit").forEach((c) => {
        c.classList.toggle("is-selected", c.getAttribute("data-id") === state.selectedCommitId);
      });
    }
  };

  // Free pan at any zoom + wheel zoom + drag-vs-click node selection
  let dragging = false;
  let captured = false;
  let draggedDist = 0;
  let lastX = 0;
  let lastY = 0;
  let activePointerId: number | null = null;

  stageViewport.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    captured = false;
    draggedDist = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    activePointerId = e.pointerId;
  });

  stageViewport.addEventListener("pointermove", (e) => {
    if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    draggedDist += Math.hypot(dx, dy);
    if (!captured && draggedDist > 4) {
      captured = true;
      stageViewport.classList.add("is-dragging");
      stageViewport.setPointerCapture?.(e.pointerId);
    }
    if (captured) {
      panX += dx;
      panY += dy;
      userAdjustedView = true;
      applyTransform();
    }
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
    dragging = false;
    activePointerId = null;
    stageViewport.classList.remove("is-dragging");
    if (captured && stageViewport.hasPointerCapture?.(e.pointerId)) {
      stageViewport.releasePointerCapture(e.pointerId);
    }
    captured = false;
  };
  stageViewport.addEventListener("pointerup", endDrag);
  stageViewport.addEventListener("pointercancel", endDrag);

  stageViewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022)), e.clientX, e.clientY);
    },
    { passive: false },
  );

  stageViewport.addEventListener("dblclick", (e) => {
    if ((e.target as Element | null)?.closest(".pele-node[data-id], .pele-commit[data-id]")) return;
    fitCanvas();
  });

  stageViewport.addEventListener("click", (e) => {
    if (draggedDist > 6) {
      draggedDist = 0;
      return;
    }
    const target = e.target as Element | null;
    if (!target) return;
    const selector = state.tab === "xrefs" ? ".pele-node[data-id]" : ".pele-commit[data-id]";
    const hit = target.closest(selector);
    const id = hit?.getAttribute("data-id");
    if (!id) return;

    if (state.tab === "xrefs" && id !== state.selectedNodeId) {
      state.selectedNodeId = id;
      if (state.hopScope !== "all") renderAll();
      else {
        syncSelectionClassesInSvg();
        renderInspectorAndFooter();
      }
    } else if (state.tab === "history" && id !== state.selectedCommitId) {
      state.selectedCommitId = id;
      state.showFullSnapshot = false;
      syncSelectionClassesInSvg();
      renderInspectorAndFooter();
    }
  });

  // Zoom + orientation controls (quiet bottom-right floating pill)
  zoomReadoutEl = btn("gp-zoom-btn", "100%", fitCanvas, "Fit & center graph");
  dirBtnEl = btn("gp-zoom-btn", "LR", () => {
    state.direction = state.direction === "LR" ? "TB" : "LR";
    if (dirBtnEl) dirBtnEl.textContent = state.direction;
    renderAll();
  }, "Switch horizontal (LR) / vertical (TB) layout");
  zoomControls.append(
    btn("gp-zoom-btn", "−", () => zoomAt(0.8), "Zoom out"),
    zoomReadoutEl,
    btn("gp-zoom-btn", "+", () => zoomAt(1.25), "Zoom in"),
    el("span", "gp-divider"),
    dirBtnEl,
  );

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (!userAdjustedView && naturalW > 0) fitCanvas();
    }).observe(stageViewport);
  }

  const renderTopbar = () => {
    topbar.innerHTML = "";
    const left = el("div", "gp-topbar-left");
    const back = el("a", "gp-back-link");
    back.href = "/";
    back.append(svgIcon("M10 3L5 8l5 5", 13), document.createTextNode("Reader"));
    const brandWrap = el("span", "gp-brand-wrap");
    const mark = el("span", "gp-brand-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML =
      '<svg viewBox="0 0 100 100" width="22" height="22" fill="none">' +
      '<rect width="100" height="100" rx="22" fill="#F8F6E7"/>' +
      '<g transform="translate(-0.34 0.15) rotate(14 50 50)">' +
      '<path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"/>' +
      '<defs><clipPath id="il-graph-nib">' +
      '<path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"/>' +
      "</clipPath></defs>" +
      '<g clip-path="url(#il-graph-nib)">' +
      '<polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"/>' +
      '<polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"/>' +
      '<polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"/>' +
      '<polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"/>' +
      '<g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)">' +
      '<path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"/>' +
      "</g>" +
      '<polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"/>' +
      "</g></g>" +
      '<rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5"/>' +
      "</svg>";
    brandWrap.append(mark, el("span", "gp-brand-title", "Graph"));
    left.append(back, brandWrap);

    const seg = el("div", "gp-segmented");
    const addTab = (id: ViewTab, label: string, iconPath: string) => {
      const b = el("button", `gp-seg-btn${state.tab === id ? " is-active" : ""}`);
      b.type = "button";
      b.append(svgIcon(iconPath, 13), document.createTextNode(label));
      b.onclick = () => {
        if (state.tab === id) return;
        state.tab = id;
        if (id === "history") ensureGitHubHistoryHydrated();
        renderAll();
      };
      seg.append(b);
    };
    addTab("xrefs", "Cross-References", "M3 8h3M10 8h3M6 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0M3 4l3 3M13 12l-3-3");
    addTab("history", "Version History", "M4 3v10M4 6a2 2 0 1 0 0-.01M12 6a2 2 0 1 0 0-.01M6 6h4M12 8v5");

    const right = el("div", "gp-topbar-right");
    const select = el("select", "gp-select");
    select.setAttribute("aria-label", "Study source");
    if (state.savedWorkspace?.source) {
      const wsLabel = state.githubConfig
        ? `Saved Workspace (${state.githubConfig.owner}/${state.githubConfig.repo})`
        : "Saved Workspace (local)";
      const opt = el("option", undefined, wsLabel);
      opt.value = "workspace";
      opt.selected = state.sourceId === "workspace";
      select.append(opt);
    }
    for (const preset of PRESETS) {
      if (preset.id === "blame-violation") continue;
      const opt = el("option", undefined, preset.label);
      opt.value = preset.id;
      opt.selected = state.sourceId === preset.id;
      select.append(opt);
    }
    select.onchange = () => {
      state.sourceId = select.value;
      state.selectedNodeId = null;
      state.selectedCommitId = null;
      state.hopScope = "all";
      renderAll();
    };

    const themeBtn = btn("gp-pill-btn", state.theme === "paper" ? "Paper" : "Ink", () => {
      state.theme = state.theme === "paper" ? "ink" : "paper";
      shell.className = `gp-shell theme-${state.theme}`;
      patchWorkspace({ theme: state.theme });
      renderTopbar();
    }, "Switch Paper / Ink theme");

    right.append(select, themeBtn);
    topbar.append(left, seg, right);
  };

  const renderToolbar = (data: ReturnType<typeof getActiveSourceData>) => {
    toolbar.innerHTML = "";
    const leftGroup = el("div", "gp-filter-group");

    if (state.tab === "xrefs") {
      const seg = el("div", "gp-segmented gp-segmented-sm");
      for (const [id, lbl] of [
        ["all", "All"],
        ["trusted", "Human"],
        ["ai", "Proposed AI"],
        ["source", "Sources"],
      ] as const) {
        seg.append(btn(`gp-seg-btn${state.provenance === id ? " is-active" : ""}`, lbl, () => {
          state.provenance = id;
          renderAll();
        }));
      }
      leftGroup.append(seg);

      if (state.hopScope !== "all") {
        const focusedLabel = state.selectedNodeId
          ? (getXrefGraph(data.source).nodeById.get(state.selectedNodeId)?.label ?? "Selection")
          : "Selection";
        leftGroup.append(
          btn("gp-pill-btn is-active", `1-hop: ${focusedLabel} ×`, () => {
            state.hopScope = "all";
            renderAll();
          }, "Clear local 1-hop filter"),
        );
      }
    } else if (data.isWorkspace) {
      const h = getHistoryGraph(data);
      const row = el("div", "gp-commit-input-row");
      const input = el("input", "gp-text-input");
      input.type = "text";
      input.value = state.commitDraft;
      input.placeholder = h.hasWorkingChanges ? "Snapshot message..." : "Working tree matches HEAD";
      input.oninput = () => { state.commitDraft = input.value; };
      const doCommit = () => {
        const existingLocal = state.savedWorkspace?.commits ?? [];
        const prevSource = existingLocal[existingLocal.length - 1]?.source ?? null;
        const msg = resolveCommitMessage(prevSource, data.source, state.commitDraft, "study.leaf", false);
        const nextCommit: SavedCommit = {
          id: `c-${Date.now()}`,
          message: msg,
          timestampSec: Math.floor(Date.now() / 1000),
          source: data.source,
          layers: data.layers,
        };
        patchWorkspace({ commits: [...existingLocal, nextCommit] });
        state.historySource = "local";
        state.userPickedHistorySource = true;
        state.commitDraft = "";
        state.selectedCommitId = `c${state.savedWorkspace?.commits?.length ?? 1}`;
        showToast(`Committed "${msg}"`);
        renderAll();
      };
      input.onkeydown = (e) => { if (e.key === "Enter") doCommit(); };
      row.append(
        input,
        btn(`gp-pill-btn${h.hasWorkingChanges ? " is-active" : ""}`, h.savedCommitCount === 0 ? "Commit first snapshot" : "Commit snapshot", doCommit),
      );
      leftGroup.append(row);
    } else {
      leftGroup.append(el("span", "gp-muted-note", "Sample study file — switch to Saved Workspace to commit and diff local Git snapshots."));
    }

    const rightGroup = el("div", "gp-filter-group");
    if (state.tab === "xrefs") {
      const legend = el("div", "gp-legend");
      for (const [dotCls, lbl] of [
        ["gp-dot-human", "Human"],
        ["gp-dot-verified", "Verified"],
        ["gp-dot-ai", "AI"],
        ["gp-dot-source", "Source"],
      ]) {
        const it = el("span", "gp-legend-item");
        it.append(el("span", `gp-dot ${dotCls}`), document.createTextNode(lbl));
        legend.append(it);
      }
      rightGroup.append(legend);
    } else if (data.isWorkspace && state.githubConfig) {
      if (state.githubCommits.length > 0) {
        const seg = el("div", "gp-segmented gp-segmented-sm");
        seg.append(
          btn(
            `gp-seg-btn${state.historySource === "github" ? " is-active" : ""}`,
            `GitHub (${state.githubCommits.length})`,
            () => {
              state.historySource = "github";
              state.userPickedHistorySource = true;
              state.selectedCommitId = null;
              renderAll();
            },
            `${state.githubConfig.owner}/${state.githubConfig.repo}`,
          ),
          btn(
            `gp-seg-btn${state.historySource === "local" ? " is-active" : ""}`,
            `Local (${(state.savedWorkspace?.commits ?? []).length})`,
            () => {
              state.historySource = "local";
              state.userPickedHistorySource = true;
              state.selectedCommitId = null;
              renderAll();
            },
          ),
        );
        rightGroup.append(seg);
      } else if (state.githubLoading) {
        rightGroup.append(el("span", "gp-muted-note", `Loading ${state.githubConfig.owner}/${state.githubConfig.repo}…`));
      }
    }

    toolbar.append(leftGroup, rightGroup);
  };

  const renderGraphSvg = (data: ReturnType<typeof getActiveSourceData>) => {
    const graphKey =
      state.tab === "xrefs"
        ? `xrefs|${state.sourceId}|${state.direction}|${state.provenance}|${state.hopScope}|${state.hopScope === "all" ? "" : state.selectedNodeId}|${data.source.length}`
        : `history|${state.sourceId}|${state.direction}|${getHistoryGraph(data).commits.map((c) => c.commitId + c.message).join(",")}`;

    if (graphKey === lastGraphRenderKey) {
      syncSelectionClassesInSvg();
      return;
    }
    lastGraphRenderKey = graphKey;

    try {
      const rendered = render(getMermaidSource(data), {
        fontFamily: "Plus Jakarta Sans, -apple-system, sans-serif",
        fontFamilyMono: '"Helix Mono", ui-monospace, monospace',
        fontSize: 13,
        padding: 20,
      });
      stageCanvas.innerHTML = rendered.svg;
      naturalW = rendered.width;
      naturalH = rendered.height;
      const svg = stageCanvas.querySelector("svg.pele") as SVGSVGElement | null;
      if (svg) {
        svg.style.width = `${rendered.width}px`;
        svg.style.height = `${rendered.height}px`;
      }
      syncSelectionClassesInSvg();
      fitCanvas();
      globalThis.requestAnimationFrame?.(() => fitCanvas());
    } catch (err) {
      stageCanvas.innerHTML = "";
      stageCanvas.append(el("div", "gp-banner", `Could not render diagram: ${err instanceof Error ? err.message : String(err)}`));
    }
  };

  const renderFooterAndDrawer = (data: ReturnType<typeof getActiveSourceData>) => {
    footerBar.innerHTML = "";
    const mermaid = getMermaidSource(data);

    let statsText: string;
    if (state.tab === "xrefs") {
      const g = getXrefGraph(data.source);
      const filtered = g.nodes.length !== g.totalUnfilteredNodes ? ` (filtered from ${g.totalUnfilteredNodes})` : "";
      statsText = `${g.nodes.length} passages · ${g.edges.length} links${filtered}`;
    } else {
      const h = getHistoryGraph(data);
      statsText = h.savedCommitCount === 0
        ? "Working tree (0 saved snapshots)"
        : `${h.savedCommitCount} saved snapshot${h.savedCommitCount === 1 ? "" : "s"}${h.hasWorkingChanges ? " + working changes" : ""}`;
    }

    const actions = el("div", "gp-export-actions");
    actions.append(
      btn(`gp-pill-btn${state.showMermaidDrawer ? " is-active" : ""}`, "Mermaid", () => {
        state.showMermaidDrawer = !state.showMermaidDrawer;
        renderFooterAndDrawer(getActiveSourceData());
      }, "Inspect or copy Mermaid source for pele.run / Obsidian / GitHub"),
    );

    if (state.tab === "xrefs") {
      actions.append(btn("gp-pill-btn", "Export .canvas", () => {
        downloadBlobFile("interleaf-xrefs.canvas", emitXrefJsonCanvas(getXrefGraph(data.source), state.translation), "application/json;charset=utf-8");
        showToast("Downloaded interleaf-xrefs.canvas (JSON Canvas v1.0)");
      }, "Export JSON Canvas v1.0 for Obsidian and OSS canvas viewers"));
    } else {
      actions.append(btn("gp-pill-btn", "Export Git (.bundle)", async () => {
        const count = await exportGitBundleFile({
          filename: "interleaf-study.bundle",
          authorName: getParsedDoc(data.source).header.by ?? "human:reader",
          commits: data.commits,
          currentSource: data.source,
          currentLayers: data.layers,
        });
        showToast(`Exported Git bundle (${count} commit${count === 1 ? "" : "s"})`);
      }, "Download standard Git repository bundle"));
    }

    footerBar.append(el("span", "gp-stats", statsText), actions);
    mermaidDrawer.style.display = state.showMermaidDrawer ? "block" : "none";
    mermaidDrawer.innerHTML = "";
    if (state.showMermaidDrawer) {
      const head = el("div", "gp-drawer-head");
      const drawerBtns = el("div", "gp-export-actions");
      drawerBtns.append(
        btn("gp-pill-btn", "Copy", async () => {
          const ok = await copyTextToClipboard(mermaid);
          showToast(ok ? "Copied Mermaid source" : "Clipboard unavailable");
        }),
        btn("gp-pill-btn", "Open pele.run ↗", async () => {
          await copyTextToClipboard(mermaid);
          showToast("Mermaid copied — paste in pele.run/playground");
          window.open("https://pele.run/playground", "_blank", "noopener,noreferrer");
        }),
      );
      head.append(el("span", "gp-section-title", "Mermaid Source (pele.run)"), drawerBtns);
      mermaidDrawer.append(head, el("pre", undefined, mermaid));
    }
  };

  const renderXrefInspector = (node: XrefGraphNode | undefined, graph: XrefGraph) => {
    inspector.innerHTML = "";
    if (!node) {
      inspector.append(
        el("h2", "gp-inspector-title", "No passage selected"),
        el("p", "gp-muted-note", "Click any passage node in the graph to inspect its verse text, marks, margin notes, chains, and provenance."),
      );
      return;
    }

    const focusGraphRef = (canonicalRef: string): boolean => {
      const targetId = refToNodeId(canonicalRef);
      if (!graph.nodeById.has(targetId)) return false;
      state.selectedNodeId = targetId;
      if (state.hopScope !== "all") renderAll();
      else {
        syncSelectionClassesInSvg();
        renderInspectorAndFooter();
      }
      return true;
    };

    // Tier 1: Passage Header (quiet, authoritative, unboxed)
    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    const provLabel = node.provenance === "ai" ? "proposed AI" : node.provenance === "verified" ? "verified" : node.provenance;
    const provEl = el("span", `gp-prov-inline is-${node.provenance}`);
    provEl.append(el("span", `gp-dot gp-dot-${node.provenance}`), document.createTextNode(provLabel));
    kicker.append(el("span", undefined, `${node.ref} · ${node.testament}`), provEl);

    const actions = el("div", "gp-quiet-actions");
    const openLink = el("a", "gp-action-link", "Open in Reader ↗");
    openLink.href = readerHrefForRef(node.ref);
    openLink.onclick = () => {
      patchWorkspace({ currentChapter: node.chapterRef });
    };
    const focusBtn = btn(
      `gp-action-btn${state.hopScope === "1" ? " is-active" : ""}`,
      state.hopScope === "1" ? "Show all passages" : "Focus 1-hop",
      () => {
        state.hopScope = state.hopScope === "1" ? "all" : "1";
        renderAll();
      },
    );
    actions.append(openLink, el("span", "gp-action-sep", "·"), focusBtn);
    head.append(kicker, el("h2", "gp-inspector-title", node.label), actions);
    inspector.append(head);

    // Tier 2: Scripture hero (borderless book prose with live phrase highlights painted directly onto verses)
    const scriptureSec = el("div", "gp-hero-scripture");
    const verses = lookupPassageVerses(node.ref, state.translation, 4);
    const matchedMarkIds = new Set<string>();

    if (verses.length > 0) {
      const prose = el("div", "gp-scripture-prose");
      for (const v of verses) {
        const p = el("p", "gp-scripture-verse");
        p.append(el("span", "gp-vnum", v.label));
        appendVerseWithMarks(p, v.text, node.marks, matchedMarkIds);
        prose.append(p);
      }
      scriptureSec.append(prose);
    } else {
      scriptureSec.append(el("p", "gp-muted-note", `Verse text for ${node.ref} is outside the bundled study chapters.`));
    }

    // Show any unmatched or whole-passage marks quietly inline (no redundant cards!)
    const unmatchedMarks = node.marks.filter((m) => !matchedMarkIds.has(m.id));
    if (unmatchedMarks.length > 0) {
      const markStrip = el("div", "gp-unmatched-marks");
      for (const m of unmatchedMarks) {
        const span = el("span", `gp-mark-quote gp-mark-${m.style}`, m.quote ?? `${m.style} mark`);
        span.title = formatActorDisplay(m.blame.by);
        markStrip.append(span);
      }
      scriptureSec.append(markStrip);
    }

    // Quiet inline tag + translation strip directly beneath Scripture
    const allTags = [...new Set([...node.marks.flatMap((m) => m.tags), ...node.notes.flatMap((n) => n.tags)])];
    const footMeta = el("div", "gp-scripture-meta");
    if (allTags.length > 0) {
      const tagsWrap = el("span", "gp-inline-tags");
      for (const t of allTags) tagsWrap.append(el("span", "gp-tag-text", t));
      footMeta.append(tagsWrap);
    }
    footMeta.append(el("span", "gp-tr-tag", state.translation));
    scriptureSec.append(footMeta);
    inspector.append(scriptureSec);

    // Tier 3: Margin Notes (clean editorial sidenotes, hairline separated, zero boxes)
    if (node.notes.length > 0) {
      const sec = el("div", "gp-tier");
      sec.append(el("h3", "gp-section-title", "Margin Notes"));
      for (const n of node.notes) {
        const isAi = classifyBlame(n.blame) === "ai";
        const isAiOrigin = n.blame.actorKind === "ai";
        const item = el("div", `gp-sidenote${isAi ? " is-ai" : ""}`);
        appendFormattedNote(item, n.text, focusGraphRef);
        const actorLabel = formatActorDisplay(n.blame.by);
        const metaRow = el("div", "gp-sidenote-meta");
        if (isAiOrigin) {
          const pillCls = n.blame.verifiedBy ? "gp-ai-pill is-verified" : "gp-ai-pill";
          const pillText = n.blame.verifiedBy
            ? `${actorLabel} · verified by ${formatActorDisplay(n.blame.verifiedBy)}`
            : `${actorLabel} · proposed`;
          metaRow.append(el("span", pillCls, pillText));
        } else {
          metaRow.textContent = actorLabel;
        }
        item.append(metaRow);
        sec.append(item);
      }
      inspector.append(sec);
    }

    // Tier 4: Chains (quiet inline trail)
    if (node.chains.length > 0) {
      const sec = el("div", "gp-tier");
      sec.append(el("h3", "gp-section-title", "Chains"));
      for (const ch of node.chains) {
        const block = el("div", "gp-chain-block");
        const headRow = el("div", "gp-chain-head");
        const chainActor = formatActorDisplay(ch.blame.by);
        headRow.append(
          el("span", "gp-chain-name", ch.name),
          el("span", "gp-link-meta", ch.rel && ch.rel !== "see" ? `${ch.rel} · ${chainActor}` : chainActor),
        );
        const stops = el("div", "gp-chain-stops");
        ch.refs.forEach((r, idx) => {
          if (idx > 0) stops.append(el("span", "gp-link-meta", "→"));
          stops.append(btn(`gp-ref-chip${r === node.ref ? " is-current" : ""}`, humanRefLabel(r), () => {
            focusGraphRef(r);
          }, r));
        });
        block.append(headRow, stops);
        sec.append(block);
      }
      inspector.append(sec);
    }

    // Tier 5: Connected Passages (clean hairline index rows, no boxes)
    const renderEdges = (title: string, edges: readonly XrefGraphNode["outgoing"][number][], isOutgoing: boolean) => {
      if (edges.length === 0) return;
      const sec = el("div", "gp-tier");
      sec.append(el("h3", "gp-section-title", `${title} · ${edges.length}`));
      const list = el("div", "gp-edge-index");
      for (const e of edges) {
        const otherRef = isOutgoing ? (e.fromRef === node.ref ? e.toRef : e.fromRef) : (e.toRef === node.ref ? e.fromRef : e.toRef);
        const arrow = e.bidirectional ? "↔" : isOutgoing ? "→" : "←";
        const prov = classifyBlame(e.blame);
        const row = el("button", "gp-edge-row");
        row.type = "button";
        const edgeActor = formatActorDisplay(e.blame.by);
        row.title = e.rel && e.rel !== "see" ? `${e.rel} · ${edgeActor}` : edgeActor;

        const left = el("span", "gp-edge-left");
        left.append(
          el("span", "gp-edge-arrow", arrow),
          el("span", "gp-edge-ref", graph.nodeByRef.get(otherRef)?.label ?? humanRefLabel(otherRef)),
        );

        const right = el("span", "gp-edge-right");
        const relLabel = e.kind === "inline" ? "note" : e.rel !== "see" ? e.rel : "";
        if (relLabel) {
          right.append(el("span", "gp-edge-rel", relLabel));
        }
        right.append(el("span", `gp-dot gp-dot-${prov}`));

        row.append(left, right);
        row.onclick = () => {
          focusGraphRef(otherRef);
        };
        list.append(row);
      }
      sec.append(list);
      inspector.append(sec);
    };

    renderEdges("Outgoing", node.outgoing, true);
    renderEdges("Incoming", node.incoming, false);
  };

  const renderHistoryInspector = (commit: HistoryCommitNode | undefined, data: ReturnType<typeof getActiveSourceData>) => {
    inspector.innerHTML = "";
    if (!commit) {
      inspector.append(
        el("h2", "gp-inspector-title", "No snapshot selected"),
        el("p", "gp-muted-note", "Click any commit node in the gitGraph to inspect its .leaf diff and artifact deltas."),
      );
      return;
    }

    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    const badgeText = commit.isWorking ? "working tree" : commit.isHead ? "HEAD" : `snapshot ${commit.index + 1}`;
    const badgeCls = commit.isHead ? "gp-prov-badge is-verified" : commit.isWorking ? "gp-prov-badge is-human" : "gp-prov-badge";
    kicker.append(el("span", undefined, `${commit.commitId} · ${formatCommitTime(commit.timestampSec)}`), el("span", badgeCls, badgeText));
    head.append(kicker, el("h2", "gp-inspector-title", commit.message));

    if (data.isWorkspace && !commit.isHead && !commit.isWorking) {
      const actions = el("div", "gp-actions-row");
      actions.append(btn("gp-primary-btn", "Restore snapshot to Workspace", () => {
        patchWorkspace({ source: commit.source, layers: commit.layers });
        showToast(`Restored "${commit.message}" to workspace`);
        renderAll();
      }));
      head.append(actions);
    }
    inspector.append(head);

    // Calm inline metric strip instead of 6 bordered stat boxes
    const metricStrip = el("div", "gp-metric-strip");
    const metrics: [string, number, number][] = [
      ["marks", commit.stats.marks, commit.delta.marksDelta],
      ["xrefs", commit.stats.xrefs, commit.delta.xrefsDelta],
      ["notes", commit.stats.notes, commit.delta.notesDelta],
      ["chains", commit.stats.chains, commit.delta.chainsDelta],
      ["lines", commit.stats.lines, commit.delta.addedLines - commit.delta.removedLines],
    ];
    metrics.forEach(([lbl, val, delta], idx) => {
      if (idx > 0) metricStrip.append(el("span", "gp-action-sep", "·"));
      const item = el("span", "gp-metric-item");
      item.append(el("strong", undefined, String(val)), document.createTextNode(` ${lbl}`));
      if (delta !== 0) {
        item.append(el("span", delta > 0 ? "gp-delta-pos" : "gp-delta-neg", `${delta > 0 ? "+" : ""}${delta}`));
      }
      metricStrip.append(item);
    });
    inspector.append(metricStrip);

    if (commit.delta.changedRefs.length > 0) {
      const refSec = el("div", "gp-tier");
      refSec.append(el("h3", "gp-section-title", `Passages Touched · ${commit.delta.changedRefs.length}`));
      const chips = el("div", "gp-chain-stops");
      for (const r of commit.delta.changedRefs) {
        chips.append(btn("gp-ref-chip", humanRefLabel(r), () => {
          state.tab = "xrefs";
          state.selectedNodeId = refToNodeId(r);
          renderAll();
        }, `${r} — inspect in Cross-References view`));
      }
      refSec.append(chips);
      inspector.append(refSec);
    }

    const diffSec = el("div", "gp-tier");
    const diffHead = el("div", "gp-inspector-kicker");
    diffHead.append(
      el("h3", "gp-section-title", state.showFullSnapshot ? `Full .leaf Snapshot (${commit.stats.lines} lines)` : `Diff vs Parent (+${commit.delta.addedLines} / −${commit.delta.removedLines})`),
      btn("gp-pill-btn", state.showFullSnapshot ? "Show diff" : "Full .leaf", () => {
        state.showFullSnapshot = !state.showFullSnapshot;
        renderInspectorAndFooter();
      }),
    );
    diffSec.append(diffHead);

    const appendDiffRow = (diffBox: HTMLElement, d: DiffLine) => {
      const rowCls =
        d.kind === "add"
          ? "leaf-diff-row is-add"
          : d.kind === "del"
            ? "leaf-diff-row is-del"
            : "leaf-diff-row is-ctx";
      const row = el("div", rowCls);
      row.append(
        el("span", "leaf-diff-num", d.oldLine !== null ? String(d.oldLine) : ""),
        el("span", "leaf-diff-num", d.newLine !== null ? String(d.newLine) : ""),
        el("span", "leaf-diff-sign", d.kind === "add" ? "+" : d.kind === "del" ? "−" : " "),
      );
      const code = el("span", "leaf-diff-code");
      const segs = styleLeafDiffLine(d);
      if (segs.length === 0) {
        code.append(document.createTextNode(" "));
      } else {
        for (const seg of segs) {
          const span = el("span", `${seg.tokenKind !== "plain" ? `tok-${seg.tokenKind}` : ""}${seg.changed ? " leaf-diff-inline" : ""}`.trim());
          appendTextWithAtRefs(span, seg.text);
          code.append(span);
        }
      }
      row.append(code);
      diffBox.append(row);
    };

    const diffBox = el("div", "leaf-diff-box");
    if (state.showFullSnapshot) {
      commit.source.replace(/\r\n/g, "\n").split("\n").forEach((line, idx) => {
        appendDiffRow(diffBox, { kind: "context", text: line, oldLine: idx + 1, newLine: idx + 1 });
      });
    } else {
      const hunks = buildDiffHunks(commit.diff, 2);
      if (hunks.length === 0) {
        diffBox.append(el("div", "leaf-diff-empty", "No text changes from previous snapshot."));
      } else {
        for (const hunk of hunks) {
          diffBox.append(el("div", "leaf-diff-hunk", hunk.header));
          for (const d of hunk.lines) appendDiffRow(diffBox, d);
        }
      }
    }
    diffSec.append(diffBox);
    inspector.append(diffSec);
  };

  const renderInspectorAndFooter = () => {
    const data = getActiveSourceData();
    ensureValidSelection(data);
    renderFooterAndDrawer(data);
    if (state.tab === "xrefs") {
      const g = getXrefGraph(data.source);
      renderXrefInspector(state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined, g);
    } else {
      const h = getHistoryGraph(data);
      renderHistoryInspector(state.selectedCommitId ? h.commitById.get(state.selectedCommitId) : undefined, data);
    }
  };

  const renderAll = () => {
    const data = getActiveSourceData();
    ensureValidSelection(data);
    renderTopbar();
    renderToolbar(data);
    renderGraphSvg(data);
    renderFooterAndDrawer(data);
    if (state.tab === "xrefs") {
      const g = getXrefGraph(data.source);
      renderXrefInspector(state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined, g);
    } else {
      const h = getHistoryGraph(data);
      renderHistoryInspector(state.selectedCommitId ? h.commitById.get(state.selectedCommitId) : undefined, data);
    }
  };

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.showMermaidDrawer) {
      state.showMermaidDrawer = false;
      renderInspectorAndFooter();
    } else if (state.tab === "xrefs" && state.hopScope !== "all") {
      state.hopScope = "all";
      renderAll();
    }
  });

  renderAll();

  // Hydrate full IndexedDB vault (complete >1.5 MB study + unlimited commits + GitHub connection)
  void loadIdbVault().then((vault) => {
    if (!vault) return;
    let shouldRender = false;
    if (vault.workspace?.source?.trim()) {
      const fullCommits =
        vault.commits.length > 0 ? vault.commits : (vault.workspace.commits ?? state.savedWorkspace?.commits ?? []);
      state.savedWorkspace = {
        ...state.savedWorkspace,
        ...vault.workspace,
        commits: fullCommits,
      };
      if (!matchedPreset && state.sourceId !== "workspace") {
        state.sourceId = "workspace";
        state.selectedNodeId = params.get("ref") ? refToNodeId(params.get("ref")!) : null;
        state.selectedCommitId = null;
      }
      if (vault.workspace.theme && vault.workspace.theme !== state.theme) {
        state.theme = vault.workspace.theme;
        shell.className = `gp-shell theme-${state.theme}`;
      }
      if (vault.workspace.translation && vault.workspace.translation !== state.translation) {
        state.translation = vault.workspace.translation;
      }
      shouldRender = true;
    }
    if (vault.github) {
      state.githubConfig = vault.github;
      shouldRender = true;
      if (state.tab === "history") {
        ensureGitHubHistoryHydrated();
      }
    }
    if (shouldRender) {
      renderAll();
    }
  });

  // Lazily hydrate full bundled Scripture corpus (BSB + KJV if active) so inspector verses resolve beyond the initial seed
  void (state.translation === "KJV" ? loadKjvTranslation() : loadFullBsbCorpus()).then((loaded) => {
    if (loaded && state.tab === "xrefs") renderInspectorAndFooter();
  });
}
