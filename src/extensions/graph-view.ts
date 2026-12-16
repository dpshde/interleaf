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
import { humanRefLabel, readerHrefForRef, splitTextWithAtRefs, type Translation } from "../core/bible";
import { buildDiffHunks, styleLeafDiffLine, type DiffLine } from "../core/diff";
import { parseDocument, type ParsedDocument } from "../core/parser";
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

function appendTextWithAtRefs(parent: HTMLElement, text: string): void {
  for (const part of splitTextWithAtRefs(text)) {
    if (part.kind === "text") {
      parent.append(document.createTextNode(part.text));
    } else {
      const a = el("a", "gp-inline-ref", part.text);
      a.href = readerHrefForRef(part.canonical);
      a.title = `Open ${humanRefLabel(part.canonical)} in Reader`;
      parent.append(a);
    }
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
    state.savedWorkspace = saveWorkspacePatch(patch, PRESETS[0].source, PRESETS[0].chapter);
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
      return {
        source: state.savedWorkspace.source,
        layers: state.savedWorkspace.layers ?? [],
        commits: state.savedWorkspace.commits ?? [],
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
    left.append(back, el("span", "gp-brand-title", "Graph"));

    const seg = el("div", "gp-segmented");
    const addTab = (id: ViewTab, label: string, iconPath: string) => {
      const b = el("button", `gp-seg-btn${state.tab === id ? " is-active" : ""}`);
      b.type = "button";
      b.append(svgIcon(iconPath, 13), document.createTextNode(label));
      b.onclick = () => {
        if (state.tab === id) return;
        state.tab = id;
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
      const opt = el("option", undefined, "Saved Workspace (local)");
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
        const msg = state.commitDraft.trim() || "Study snapshot";
        const nextCommit: SavedCommit = {
          id: `c-${Date.now()}`,
          message: msg,
          timestampSec: Math.floor(Date.now() / 1000),
          source: data.source,
          layers: data.layers,
        };
        patchWorkspace({ commits: [...data.commits, nextCommit] });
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
        fontFamilyMono: "IBM Plex Mono, ui-monospace, monospace",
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
          authorName: getParsedDoc(data.source).header.by ?? "human:dylan",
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

    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    const provLabel = node.provenance === "ai" ? "proposed AI" : node.provenance === "verified" ? "human-verified" : node.provenance;
    kicker.append(el("span", undefined, `${node.ref} · ${node.bookName} (${node.testament})`), el("span", `gp-prov-badge is-${node.provenance}`, provLabel));

    const actions = el("div", "gp-actions-row");
    actions.append(
      btn("gp-primary-btn", "Open in Reader", () => {
        patchWorkspace({ currentChapter: node.chapterRef });
        window.location.href = readerHrefForRef(node.ref);
      }),
      btn(`gp-pill-btn${state.hopScope === "1" ? " is-active" : ""}`, state.hopScope === "1" ? "Show all passages" : "Focus 1-hop", () => {
        state.hopScope = state.hopScope === "1" ? "all" : "1";
        renderAll();
      }),
    );
    head.append(kicker, el("h2", "gp-inspector-title", node.label), actions);
    inspector.append(head);

    // Scripture text preview
    const scriptureSec = el("div", "gp-section");
    scriptureSec.append(el("h3", "gp-section-title", `Scripture (${state.translation})`));
    const verses = lookupPassageVerses(node.ref, state.translation, 4);
    if (verses.length > 0) {
      const box = el("div", "gp-scripture-box");
      for (const v of verses) {
        const row = el("div");
        row.append(el("span", "gp-vnum", v.label), document.createTextNode(v.text));
        box.append(row);
      }
      scriptureSec.append(box);
    } else {
      scriptureSec.append(el("p", "gp-muted-note", `Passage text for ${node.ref} is outside the bundled study chapters; canonical coordinates and links still resolve cleanly.`));
    }
    inspector.append(scriptureSec);

    if (node.marks.length > 0) {
      const sec = el("div", "gp-section");
      sec.append(el("h3", "gp-section-title", `Highlights (${node.marks.length})`));
      const list = el("div", "gp-list");
      for (const m of node.marks) {
        const card = el("div", `gp-card${classifyBlame(m.blame) === "ai" ? " is-ai" : ""}`);
        const text = el("div", "gp-card-text");
        text.append(el("span", `gp-mark-quote gp-mark-${m.style}`, m.quote ?? `${m.style} mark on ${m.ref}`));
        const meta = el("div", "gp-card-meta");
        meta.append(el("span", undefined, m.tags.join(" ") || m.style), el("span", undefined, m.blame.verifiedBy ? `${m.blame.by} · verified ${m.blame.verifiedBy}` : m.blame.by));
        card.append(text, meta);
        list.append(card);
      }
      sec.append(list);
      inspector.append(sec);
    }

    if (node.notes.length > 0) {
      const sec = el("div", "gp-section");
      sec.append(el("h3", "gp-section-title", `Margin Notes (${node.notes.length})`));
      const list = el("div", "gp-list");
      for (const n of node.notes) {
        const card = el("div", `gp-card${classifyBlame(n.blame) === "ai" ? " is-ai" : ""}`);
        const body = el("div", "gp-card-text");
        appendTextWithAtRefs(body, n.text);
        const meta = el("div", "gp-card-meta");
        meta.append(el("span", undefined, n.tags.join(" ") || `line ${n.line}`), el("span", undefined, n.blame.verifiedBy ? `${n.blame.by} · verified` : n.blame.by));
        card.append(body, meta);
        list.append(card);
      }
      sec.append(list);
      inspector.append(sec);
    }

    if (node.chains.length > 0) {
      const sec = el("div", "gp-section");
      sec.append(el("h3", "gp-section-title", `Chains (${node.chains.length})`));
      const list = el("div", "gp-list");
      for (const ch of node.chains) {
        const card = el("div", "gp-card");
        const meta = el("div", "gp-card-meta");
        meta.append(el("span", undefined, ch.name), el("span", undefined, `${ch.rel} · ${ch.blame.by}`));
        const stops = el("div", "gp-chain-stops");
        ch.refs.forEach((r, idx) => {
          if (idx > 0) stops.append(el("span", "gp-link-meta", "→"));
          stops.append(btn(`gp-ref-chip${r === node.ref ? " is-current" : ""}`, r, () => {
            const targetId = refToNodeId(r);
            if (!graph.nodeById.has(targetId)) return;
            state.selectedNodeId = targetId;
            syncSelectionClassesInSvg();
            renderInspectorAndFooter();
          }));
        });
        card.append(meta, stops);
        list.append(card);
      }
      sec.append(list);
      inspector.append(sec);
    }

    const renderEdges = (title: string, edges: readonly XrefGraphNode["outgoing"][number][], isOutgoing: boolean) => {
      if (edges.length === 0) return;
      const sec = el("div", "gp-section");
      sec.append(el("h3", "gp-section-title", `${title} (${edges.length})`));
      const list = el("div", "gp-list");
      for (const e of edges) {
        const otherRef = isOutgoing ? (e.fromRef === node.ref ? e.toRef : e.fromRef) : (e.toRef === node.ref ? e.fromRef : e.toRef);
        const arrow = e.bidirectional ? "↔" : isOutgoing ? "→" : "←";
        const row = el("button", "gp-link-row");
        row.type = "button";
        row.append(
          el("span", "gp-link-ref", `${arrow} ${graph.nodeByRef.get(otherRef)?.label ?? otherRef}`),
          el("span", "gp-link-meta", `${e.kind === "chain" ? `chain · ${e.rel}` : e.kind === "inline" ? "[[REF]]" : e.rel} · ${e.blame.by}`),
        );
        row.onclick = () => {
          const targetId = refToNodeId(otherRef);
          if (!graph.nodeById.has(targetId)) return;
          state.selectedNodeId = targetId;
          if (state.hopScope !== "all") renderAll();
          else {
            syncSelectionClassesInSvg();
            renderInspectorAndFooter();
          }
        };
        list.append(row);
      }
      sec.append(list);
      inspector.append(sec);
    };

    renderEdges("Outgoing Links", node.outgoing, true);
    renderEdges("Incoming Backlinks", node.incoming, false);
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

    const statGrid = el("div", "gp-stat-grid");
    for (const [lbl, val, delta] of [
      ["Marks", commit.stats.marks, commit.delta.marksDelta],
      ["Xrefs", commit.stats.xrefs, commit.delta.xrefsDelta],
      ["Notes", commit.stats.notes, commit.delta.notesDelta],
      ["Chains", commit.stats.chains, commit.delta.chainsDelta],
      ["Reads", commit.stats.reads, commit.delta.readsDelta],
      ["Lines", commit.stats.lines, commit.delta.addedLines - commit.delta.removedLines],
    ] as const) {
      const cell = el("div", "gp-stat-cell");
      const valEl = el("div", "gp-stat-val", String(val));
      if (delta !== 0) valEl.append(el("span", delta > 0 ? "gp-delta-pos" : "gp-delta-neg", `${delta > 0 ? "+" : ""}${delta}`));
      cell.append(valEl, el("span", "gp-stat-lbl", lbl));
      statGrid.append(cell);
    }
    inspector.append(statGrid);

    if (commit.delta.changedRefs.length > 0) {
      const refSec = el("div", "gp-section");
      refSec.append(el("h3", "gp-section-title", `Passages Touched (${commit.delta.changedRefs.length})`));
      const chips = el("div", "gp-chain-stops");
      for (const r of commit.delta.changedRefs) {
        chips.append(btn("gp-ref-chip", r, () => {
          state.tab = "xrefs";
          state.selectedNodeId = refToNodeId(r);
          renderAll();
        }, "Inspect this passage in Cross-References view"));
      }
      refSec.append(chips);
      inspector.append(refSec);
    }

    const diffSec = el("div", "gp-section");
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

  // Lazily hydrate full bundled Scripture corpus (BSB + KJV if active) so inspector verses resolve beyond the initial seed
  void (state.translation === "KJV" ? loadKjvTranslation() : loadFullBsbCorpus()).then((loaded) => {
    if (loaded && state.tab === "xrefs") renderInspectorAndFooter();
  });
}
