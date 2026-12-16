/**
 * Interleaf Graph Preview — Opt-in, non-core UI extension mounted on `/preview/graph`.
 *
 * Visualizes:
 *   1. Cross-references (`xref`, `chain`, inline `[[REF]]`) via Mermaid `flowchart` + `pele`
 *   2. Version history (`StudyCommit[]`) via Mermaid `gitGraph` + `pele`
 *
 * Every node and commit is clickable for calm, book-style details, diffs, and
 * one-way open-format exports (Mermaid / pele.run, JSON Canvas `.canvas`,
 * Graphviz `.dot`, and standard Git `.bundle`).
 */

import { register, render } from "pele/core";
import flowchart from "pele/diagrams/flowchart";
import gitGraph from "pele/diagrams/gitGraph";
import { humanRefLabel, readerHrefForRef, splitTextWithAtRefs, type Translation } from "../core/bible";
import { buildGitBundle } from "../core/git-bundle";
import { parseDocument } from "../core/parser";
import { PRESETS } from "../core/presets";
import { loadSavedWorkspace, type SavedCommit, type SavedOverlayLayer, type SavedWorkspace } from "../storage";
import {
  buildHistoryGraph,
  buildPreviewCommitsForSource,
  buildXrefGraph,
  classifyBlame,
  emitHistoryMermaid,
  emitXrefDot,
  emitXrefJsonCanvas,
  emitXrefMermaid,
  lookupPassageVerses,
  refToNodeId,
  type EdgeKindFilter,
  type GraphDirection,
  type HistoryCommitNode,
  type HistoryGraph,
  type HopScope,
  type ProvenanceFilter,
  type XrefGraph,
  type XrefGraphNode,
} from "./graph-model";
import "./graph-preview.css";

register(flowchart, gitGraph);

const STORAGE_KEY = "interleaf.workspace.v1";

type PreviewTab = "xrefs" | "history";

interface PreviewState {
  tab: PreviewTab;
  sourceId: string; // "workspace" or preset.id
  theme: "paper" | "ink";
  translation: Translation;
  direction: GraphDirection;
  groupByBook: boolean;
  provenance: ProvenanceFilter;
  edgeKind: EdgeKindFilter;
  hopScope: HopScope;
  selectedNodeId: string | null;
  selectedCommitId: string | null;
  showMermaidDrawer: boolean;
  showFullSnapshot: boolean;
  commitDraft: string;
  toast: string | null;
  // Saved workspace snapshot loaded from localStorage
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

function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadBytes(filename: string, bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function formatCommitTime(sec: number): string {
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

function writeWorkspacePatch(patch: Partial<SavedWorkspace>): Partial<SavedWorkspace> {
  const existing = loadSavedWorkspace() ?? {};
  const merged: Partial<SavedWorkspace> = {
    source: PRESETS[0].source,
    currentChapter: PRESETS[0].chapter,
    translation: "BSB",
    viewV11n: "eng",
    layout: "paragraph",
    theme: "paper",
    ...existing,
    ...patch,
  };
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore private browsing / storage quota errors gracefully
  }
  return merged;
}

function appendTextWithAtRefs(parent: HTMLElement, text: string): void {
  const segs = splitTextWithAtRefs(text);
  for (const seg of segs) {
    if (seg.kind === "text") {
      parent.append(document.createTextNode(seg.text));
    } else {
      const a = document.createElement("a");
      a.className = "gp-at-ref";
      a.href = readerHrefForRef(seg.canonical);
      a.title = `Open ${humanRefLabel(seg.canonical)} in reader`;
      a.textContent = seg.text;
      parent.append(a);
    }
  }
}

export function mountGraphPreview(root: HTMLElement): void {
  const params = new URLSearchParams(window.location.search);
  const saved = loadSavedWorkspace();
  const hasSavedWorkspace = Boolean(saved?.source?.trim());
  const paramPreset = params.get("preset");
  const matchedPreset = paramPreset ? PRESETS.find((p) => p.id === paramPreset) : null;

  const initialSourceId = matchedPreset
    ? matchedPreset.id
    : hasSavedWorkspace
      ? "workspace"
      : PRESETS[0].id;

  const initialTab: PreviewTab = params.get("tab") === "history" ? "history" : "xrefs";
  const initialRefParam = params.get("ref");

  const state: PreviewState = {
    tab: initialTab,
    sourceId: initialSourceId,
    theme: saved?.theme === "ink" ? "ink" : "paper",
    translation: saved?.translation === "KJV" ? "KJV" : "BSB",
    direction: "LR",
    groupByBook: true,
    provenance: "all",
    edgeKind: "all",
    hopScope: "all",
    selectedNodeId: initialRefParam ? refToNodeId(initialRefParam) : null,
    selectedCommitId: null,
    showMermaidDrawer: false,
    showFullSnapshot: false,
    commitDraft: "",
    toast: null,
    savedWorkspace: saved,
  };

  let lastGraphRenderKey = "";
  let toastTimer: number | null = null;
  let panX = 0;
  let panY = 0;
  let scale = 1;
  let naturalW = 0;
  let naturalH = 0;

  const shell = el("div", `gp-shell theme-${state.theme}`);
  const topbar = el("header", "gp-topbar");
  const main = el("main", "gp-main");
  const canvasCol = el("section", "gp-canvas-col");
  const toolbar = el("div", "gp-toolbar");
  const stageWrap = el("div", "gp-stage-wrap");
  const stageViewport = el("div", "gp-stage-viewport");
  const stageCanvas = el("div", "gp-stage-canvas");
  stageViewport.appendChild(stageCanvas);
  const stageHint = el("div", "gp-stage-hint", "Click any node for details · Drag anywhere to pan · Scroll to zoom");
  const zoomControls = el("div", "gp-zoom-controls");
  const footerBar = el("div", "gp-footer-bar");
  const mermaidDrawer = el("div", "gp-mermaid-drawer");
  const inspector = el("aside", "gp-inspector");

  let zoomReadoutEl: HTMLButtonElement | null = null;

  const applyTransform = () => {
    stageCanvas.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    stageWrap.style.backgroundPosition = `${panX.toFixed(1)}px ${panY.toFixed(1)}px`;
    if (zoomReadoutEl) {
      zoomReadoutEl.textContent = `${Math.round(scale * 100)}%`;
    }
  };

  const fitCanvas = () => {
    const rect = stageViewport.getBoundingClientRect();
    const vw = rect.width || 800;
    const vh = rect.height || 520;
    const pad = 44;
    if (naturalW > 0 && naturalH > 0) {
      const fitScale = Math.min((vw - pad * 2) / naturalW, (vh - pad * 2) / naturalH, 1.35);
      scale = Math.max(0.25, Math.min(4, fitScale));
      panX = (vw - naturalW * scale) / 2;
      panY = (vh - naturalH * scale) / 2;
    } else {
      scale = 1;
      panX = pad;
      panY = pad;
    }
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
    applyTransform();
  };

  stageWrap.append(stageViewport, stageHint, zoomControls);
  canvasCol.append(toolbar, stageWrap, footerBar, mermaidDrawer);
  main.append(canvasCol, inspector);
  shell.append(topbar, main);
  root.innerHTML = "";
  root.appendChild(shell);

  let toastEl: HTMLDivElement | null = null;
  const showToast = (msg: string) => {
    state.toast = msg;
    if (!toastEl) {
      toastEl = el("div", "gp-toast");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.display = "block";
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      if (toastEl) toastEl.style.display = "none";
      state.toast = null;
    }, 2400);
  };

  const getActiveSourceData = (): {
    label: string;
    source: string;
    layers: readonly SavedOverlayLayer[];
    commits: readonly SavedCommit[];
    isWorkspace: boolean;
    isPreviewSampleCommits: boolean;
  } => {
    if (state.sourceId === "workspace" && state.savedWorkspace?.source) {
      const commits = state.savedWorkspace.commits ?? [];
      if (commits.length > 0) {
        return {
          label: "Saved Workspace",
          source: state.savedWorkspace.source,
          layers: state.savedWorkspace.layers ?? [],
          commits,
          isWorkspace: true,
          isPreviewSampleCommits: false,
        };
      }
      return {
        label: "Saved Workspace",
        source: state.savedWorkspace.source,
        layers: state.savedWorkspace.layers ?? [],
        commits: buildPreviewCommitsForSource(state.savedWorkspace.source),
        isWorkspace: true,
        isPreviewSampleCommits: true,
      };
    }

    const preset = PRESETS.find((p) => p.id === state.sourceId) ?? PRESETS[0];
    return {
      label: preset.label,
      source: preset.source,
      layers: [],
      commits: buildPreviewCommitsForSource(preset.source),
      isWorkspace: false,
      isPreviewSampleCommits: true,
    };
  };

  const computeDerived = (): {
    data: ReturnType<typeof getActiveSourceData>;
    doc: ReturnType<typeof parseDocument>;
    xrefGraph: XrefGraph;
    historyGraph: HistoryGraph;
    mermaidSource: string;
  } => {
    const data = getActiveSourceData();
    const doc = parseDocument(data.source);

    const xrefGraph = buildXrefGraph(doc, {
      provenance: state.provenance,
      edgeKind: state.edgeKind,
      focusNodeId: state.selectedNodeId,
      hopScope: state.hopScope,
    });

    if (state.selectedNodeId && !xrefGraph.nodeById.has(state.selectedNodeId)) {
      state.selectedNodeId = xrefGraph.nodes[0]?.nodeId ?? null;
    } else if (!state.selectedNodeId && xrefGraph.nodes.length > 0) {
      state.selectedNodeId = xrefGraph.nodes[0].nodeId;
    }

    const historyGraph = buildHistoryGraph(data.commits, data.source, data.layers, {
      isPreviewSample: data.isPreviewSampleCommits,
    });

    if (state.selectedCommitId && !historyGraph.commitById.has(state.selectedCommitId)) {
      state.selectedCommitId = historyGraph.commits[historyGraph.commits.length - 1]?.commitId ?? null;
    } else if (!state.selectedCommitId && historyGraph.commits.length > 0) {
      state.selectedCommitId = historyGraph.commits[historyGraph.commits.length - 1].commitId;
    }

    const mermaidSource =
      state.tab === "xrefs"
        ? emitXrefMermaid(xrefGraph, {
            direction: state.direction,
            groupByBook: state.groupByBook,
            selectedNodeId: state.selectedNodeId,
          })
        : emitHistoryMermaid(historyGraph, {
            direction: state.direction,
            selectedCommitId: state.selectedCommitId,
          });

    return { data, doc, xrefGraph, historyGraph, mermaidSource };
  };

  const syncSelectionClassesInSvg = () => {
    const svg = stageViewport.querySelector("svg.pele");
    if (!svg) return;
    if (state.tab === "xrefs") {
      svg.querySelectorAll(".pele-node").forEach((nodeEl) => {
        const id = nodeEl.getAttribute("data-id");
        nodeEl.classList.toggle("is-selected", id === state.selectedNodeId);
      });
    } else {
      svg.querySelectorAll(".pele-commit").forEach((commitEl) => {
        const id = commitEl.getAttribute("data-id");
        commitEl.classList.toggle("is-selected", id === state.selectedCommitId);
      });
    }
  };

  // Smooth free pan (works at any zoom level) + wheel zoom + drag-vs-click selection
  let dragging = false;
  let captured = false;
  let draggedDist = 0;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let activePointerId: number | null = null;

  stageViewport.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    captured = false;
    draggedDist = 0;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    activePointerId = e.pointerId;
  });

  stageViewport.addEventListener("pointermove", (e) => {
    if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    draggedDist += Math.hypot(dx, dy);
    if (!captured && draggedDist > 4) {
      captured = true;
      stageViewport.classList.add("is-dragging");
      stageViewport.setPointerCapture?.(e.pointerId);
    }
    if (captured) {
      panX += dx;
      panY += dy;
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
      // Support both mouse wheel zoom and trackpad pinch / scroll zoom smoothly
      const intensity = e.ctrlKey ? 0.01 : 0.0022;
      const factor = Math.exp(-e.deltaY * intensity);
      zoomAt(factor, e.clientX, e.clientY);
    },
    { passive: false },
  );

  stageViewport.addEventListener("dblclick", (e) => {
    const target = e.target as Element | null;
    if (target?.closest(".pele-node[data-id], .pele-commit[data-id]")) return;
    fitCanvas();
  });

  stageViewport.addEventListener("click", (e) => {
    if (draggedDist > 6) {
      draggedDist = 0;
      return;
    }
    const target = e.target as Element | null;
    if (!target) return;

    if (state.tab === "xrefs") {
      const nodeGroup = target.closest(".pele-node[data-id]");
      if (nodeGroup) {
        const id = nodeGroup.getAttribute("data-id");
        if (id && id !== state.selectedNodeId) {
          state.selectedNodeId = id;
          if (state.hopScope !== "all") {
            renderAll();
          } else {
            syncSelectionClassesInSvg();
            renderInspectorAndDrawer();
          }
        }
      }
    } else {
      const commitGroup = target.closest(".pele-commit[data-id]");
      if (commitGroup) {
        const id = commitGroup.getAttribute("data-id");
        if (id && id !== state.selectedCommitId) {
          state.selectedCommitId = id;
          state.showFullSnapshot = false;
          syncSelectionClassesInSvg();
          renderInspectorAndDrawer();
        }
      }
    }
  });

  // Zoom control buttons
  const buildZoomControls = () => {
    zoomControls.innerHTML = "";
    const zoomOutBtn = el("button", "gp-zoom-btn", "−");
    zoomOutBtn.type = "button";
    zoomOutBtn.title = "Zoom out";
    zoomOutBtn.onclick = () => zoomAt(0.8);

    const fitBtn = el("button", "gp-zoom-btn", "100%");
    fitBtn.type = "button";
    fitBtn.title = "Fit & center graph";
    fitBtn.onclick = () => fitCanvas();
    zoomReadoutEl = fitBtn;

    const zoomInBtn = el("button", "gp-zoom-btn", "+");
    zoomInBtn.type = "button";
    zoomInBtn.title = "Zoom in";
    zoomInBtn.onclick = () => zoomAt(1.25);

    zoomControls.append(zoomOutBtn, fitBtn, zoomInBtn);
  };
  buildZoomControls();

  const renderTopbar = () => {
    topbar.innerHTML = "";

    const left = el("div", "gp-topbar-left");
    const back = el("a", "gp-back-link");
    back.href = "/";
    back.append(svgIcon("M10 3L5 8l5 5", 13), document.createTextNode("Reader"));

    const brand = el("div", "gp-brand");
    brand.append(
      el("span", "gp-brand-title", "Interleaf Graph"),
      el("span", "gp-brand-badge", "extra view · pele.run"),
    );
    left.append(back, brand);

    const center = el("div", "gp-topbar-center");
    const seg = el("div", "gp-segmented");

    const xrefsBtn = el("button", `gp-seg-btn${state.tab === "xrefs" ? " is-active" : ""}`);
    xrefsBtn.type = "button";
    xrefsBtn.append(
      svgIcon("M3 8h3M10 8h3M6 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0M3 4l3 3M13 12l-3-3", 13),
      document.createTextNode("Cross-References"),
    );
    xrefsBtn.onclick = () => {
      if (state.tab === "xrefs") return;
      state.tab = "xrefs";
      renderAll();
    };

    const historyBtn = el("button", `gp-seg-btn${state.tab === "history" ? " is-active" : ""}`);
    historyBtn.type = "button";
    historyBtn.append(
      svgIcon("M4 3v10M4 6a2 2 0 1 0 0-.01M12 6a2 2 0 1 0 0-.01M6 6h4M12 8v5", 13),
      document.createTextNode("Version History"),
    );
    historyBtn.onclick = () => {
      if (state.tab === "history") return;
      state.tab = "history";
      renderAll();
    };

    seg.append(xrefsBtn, historyBtn);
    center.append(seg);

    const right = el("div", "gp-topbar-right");
    const select = el("select", "gp-select");
    select.setAttribute("aria-label", "Study source");
    if (state.savedWorkspace?.source) {
      const opt = el("option", undefined, "Saved Workspace (local)");
      opt.value = "workspace";
      opt.selected = state.sourceId === "workspace";
      select.appendChild(opt);
    }
    for (const preset of PRESETS) {
      if (preset.id === "blame-violation") continue;
      const opt = el("option", undefined, preset.label);
      opt.value = preset.id;
      opt.selected = state.sourceId === preset.id;
      select.appendChild(opt);
    }
    select.onchange = () => {
      state.sourceId = select.value;
      state.selectedNodeId = null;
      state.selectedCommitId = null;
      state.hopScope = "all";
      renderAll();
    };

    const themeBtn = el("button", "gp-pill-btn", state.theme === "paper" ? "Paper" : "Ink");
    themeBtn.type = "button";
    themeBtn.title = "Switch Paper / Ink theme";
    themeBtn.onclick = () => {
      state.theme = state.theme === "paper" ? "ink" : "paper";
      shell.className = `gp-shell theme-${state.theme}`;
      writeWorkspacePatch({ theme: state.theme });
      renderTopbar();
    };

    right.append(select, themeBtn);
    topbar.append(left, center, right);
  };

  const renderToolbar = (derived: ReturnType<typeof computeDerived>) => {
    toolbar.innerHTML = "";
    const leftGroup = el("div", "gp-filter-group");

    if (state.tab === "xrefs") {
      leftGroup.append(el("span", "gp-filter-label", "Scope"));
      const scopes: { id: HopScope; label: string }[] = [
        { id: "all", label: "All" },
        { id: "1", label: "1-hop" },
        { id: "2", label: "2-hop" },
      ];
      for (const s of scopes) {
        const btn = el("button", `gp-pill-btn${state.hopScope === s.id ? " is-active" : ""}`, s.label);
        btn.type = "button";
        btn.onclick = () => {
          state.hopScope = s.id;
          renderAll();
        };
        leftGroup.append(btn);
      }

      leftGroup.append(el("span", "gp-divider"), el("span", "gp-filter-label", "Blame"));
      const provs: { id: ProvenanceFilter; label: string; isAi?: boolean }[] = [
        { id: "all", label: "All" },
        { id: "trusted", label: "Human & Verified" },
        { id: "ai", label: "Proposed AI", isAi: true },
        { id: "source", label: "Sources" },
      ];
      for (const p of provs) {
        const cls = `gp-pill-btn${p.isAi ? " is-ai" : ""}${state.provenance === p.id ? " is-active" : ""}`;
        const btn = el("button", cls, p.label);
        btn.type = "button";
        btn.onclick = () => {
          state.provenance = p.id;
          renderAll();
        };
        leftGroup.append(btn);
      }

      leftGroup.append(el("span", "gp-divider"), el("span", "gp-filter-label", "Links"));
      const kinds: { id: EdgeKindFilter; label: string }[] = [
        { id: "all", label: "All" },
        { id: "xref", label: "Xrefs" },
        { id: "chain", label: "Chains" },
        { id: "inline", label: "[[REF]]" },
      ];
      for (const k of kinds) {
        const btn = el("button", `gp-pill-btn${state.edgeKind === k.id ? " is-active" : ""}`, k.label);
        btn.type = "button";
        btn.onclick = () => {
          state.edgeKind = k.id;
          renderAll();
        };
        leftGroup.append(btn);
      }

      leftGroup.append(el("span", "gp-divider"));
      const groupBtn = el(
        "button",
        `gp-pill-btn${state.groupByBook ? " is-active" : ""}`,
        "Book groups",
      );
      groupBtn.type = "button";
      groupBtn.onclick = () => {
        state.groupByBook = !state.groupByBook;
        renderAll();
      };
      leftGroup.append(groupBtn);
    } else {
      if (derived.data.isWorkspace && !derived.data.isPreviewSampleCommits) {
        const row = el("div", "gp-commit-input-row");
        const input = el("input", "gp-text-input");
        input.type = "text";
        input.value = state.commitDraft;
        input.placeholder = derived.historyGraph.hasWorkingChanges
          ? "Snapshot message..."
          : "Working tree matches HEAD";
        input.oninput = () => {
          state.commitDraft = input.value;
        };

        const commitBtn = el(
          "button",
          `gp-pill-btn${derived.historyGraph.hasWorkingChanges ? " is-active" : ""}`,
          "Commit snapshot",
        );
        commitBtn.type = "button";
        commitBtn.onclick = () => {
          const msg = state.commitDraft.trim() || "Study snapshot";
          const nextCommit: SavedCommit = {
            id: `c-${Date.now()}`,
            message: msg,
            timestampSec: Math.floor(Date.now() / 1000),
            source: derived.data.source,
            layers: derived.data.layers,
          };
          const updated = writeWorkspacePatch({
            commits: [...derived.data.commits, nextCommit],
          });
          state.savedWorkspace = updated;
          state.commitDraft = "";
          state.selectedCommitId = `c${(updated.commits?.length ?? 1)}`;
          showToast(`Committed "${msg}"`);
          renderAll();
        };
        row.append(input, commitBtn);
        leftGroup.append(row);
      } else {
        leftGroup.append(
          el(
            "span",
            "gp-muted-note",
            derived.data.isWorkspace
              ? "Preview timeline from your workspace — save commits in the Reader's History tab to track real Git snapshots."
              : "Preview timeline showing how this preset evolves across snapshots.",
          ),
        );
      }
    }

    const rightGroup = el("div", "gp-filter-group");
    if (state.tab === "xrefs") {
      const legend = el("div", "gp-legend");
      const items: [string, string][] = [
        ["gp-dot-human", "Human"],
        ["gp-dot-verified", "Verified"],
        ["gp-dot-ai", "AI proposed"],
        ["gp-dot-source", "Source"],
      ];
      for (const [dotCls, lbl] of items) {
        const it = el("span", "gp-legend-item");
        it.append(el("span", `gp-dot ${dotCls}`), document.createTextNode(lbl));
        legend.append(it);
      }
      rightGroup.append(legend, el("span", "gp-divider"));
    }

    const dirBtn = el("button", "gp-pill-btn", state.direction === "LR" ? "Layout: LR" : "Layout: TB");
    dirBtn.type = "button";
    dirBtn.onclick = () => {
      state.direction = state.direction === "LR" ? "TB" : "LR";
      renderAll();
    };
    rightGroup.append(dirBtn);

    toolbar.append(leftGroup, rightGroup);
  };

  const renderGraphSvg = (derived: ReturnType<typeof computeDerived>) => {
    const graphKey =
      state.tab === "xrefs"
        ? `xrefs|${state.sourceId}|${state.direction}|${state.groupByBook}|${state.provenance}|${state.edgeKind}|${state.hopScope}|${state.hopScope === "all" ? "" : state.selectedNodeId}|${derived.data.source.length}`
        : `history|${state.sourceId}|${state.direction}|${derived.historyGraph.commits.map((c) => c.commitId + c.message).join(",")}`;

    if (graphKey === lastGraphRenderKey) {
      syncSelectionClassesInSvg();
      return;
    }
    lastGraphRenderKey = graphKey;

    try {
      const rendered = render(derived.mermaidSource, {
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
      stageCanvas.appendChild(
        el(
          "div",
          "gp-banner",
          `Could not render diagram: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  };

  const renderFooterAndDrawer = (derived: ReturnType<typeof computeDerived>) => {
    footerBar.innerHTML = "";
    const statsText =
      state.tab === "xrefs"
        ? `${derived.xrefGraph.nodes.length} passages · ${derived.xrefGraph.edges.length} links${
            derived.xrefGraph.nodes.length !== derived.xrefGraph.totalUnfilteredNodes
              ? ` (filtered from ${derived.xrefGraph.totalUnfilteredNodes})`
              : ""
          }`
        : `${derived.historyGraph.commits.length} snapshots${
            derived.historyGraph.isPreviewSample ? " (preview sample)" : " (local Git history)"
          }`;

    const statsEl = el("span", "gp-stats", statsText);
    const actions = el("div", "gp-export-actions");

    const sourceBtn = el(
      "button",
      `gp-pill-btn${state.showMermaidDrawer ? " is-active" : ""}`,
      "Mermaid source",
    );
    sourceBtn.type = "button";
    sourceBtn.onclick = () => {
      state.showMermaidDrawer = !state.showMermaidDrawer;
      renderFooterAndDrawer(computeDerived());
    };

    const copyBtn = el("button", "gp-pill-btn", "Copy Mermaid");
    copyBtn.type = "button";
    copyBtn.onclick = async () => {
      const ok = await copyText(derived.mermaidSource);
      showToast(ok ? "Copied Mermaid source to clipboard" : "Clipboard unavailable");
    };

    const peleBtn = el("button", "gp-pill-btn", "Open pele.run");
    peleBtn.type = "button";
    peleBtn.title = "Copy Mermaid source and open pele.run/playground";
    peleBtn.onclick = async () => {
      await copyText(derived.mermaidSource);
      showToast("Mermaid copied — paste in pele.run/playground");
      window.open("https://pele.run/playground", "_blank", "noopener,noreferrer");
    };

    actions.append(sourceBtn, copyBtn, peleBtn);

    if (state.tab === "xrefs") {
      const canvasBtn = el("button", "gp-pill-btn", "Export .canvas");
      canvasBtn.type = "button";
      canvasBtn.title = "Export JSON Canvas v1.0 for Obsidian and OSS canvas viewers";
      canvasBtn.onclick = () => {
        const json = emitXrefJsonCanvas(derived.xrefGraph, state.translation);
        downloadText("interleaf-xrefs.canvas", json, "application/json;charset=utf-8");
        showToast("Downloaded interleaf-xrefs.canvas (JSON Canvas v1.0)");
      };

      const dotBtn = el("button", "gp-pill-btn", "Export .dot");
      dotBtn.type = "button";
      dotBtn.title = "Export Graphviz DOT file";
      dotBtn.onclick = () => {
        const dot = emitXrefDot(derived.xrefGraph);
        downloadText("interleaf-xrefs.dot", dot);
        showToast("Downloaded interleaf-xrefs.dot (Graphviz)");
      };

      actions.append(canvasBtn, dotBtn);
    } else {
      const bundleBtn = el("button", "gp-pill-btn", "Export Git (.bundle)");
      bundleBtn.type = "button";
      bundleBtn.title = "Download standard Git repository bundle for any Git graph viewer";
      bundleBtn.onclick = async () => {
        const authorRaw = (derived.doc.header.by ?? "human:dylan").replace(/^human:/, "").trim() || "Interleaf User";
        const email = `${authorRaw.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "study"}@interleaf.local`;
        const commitsInput = derived.historyGraph.commits.map((c) => ({
          message: c.message,
          timestampSec: c.timestampSec,
          authorName: authorRaw,
          authorEmail: email,
          files: [
            { path: "study.leaf", content: c.source },
            ...c.layers.map((l) => ({
              path: l.name.endsWith(".leaf") ? l.name : `${l.name}.leaf`,
              content: l.source,
            })),
          ],
        }));
        const bundle = await buildGitBundle(commitsInput, "main");
        downloadBytes("interleaf-study.bundle", bundle.bytes);
        showToast(`Exported Git bundle (${bundle.commitCount} commits)`);
      };
      actions.append(bundleBtn);
    }

    footerBar.append(statsEl, actions);

    mermaidDrawer.style.display = state.showMermaidDrawer ? "block" : "none";
    mermaidDrawer.innerHTML = "";
    if (state.showMermaidDrawer) {
      const pre = el("pre", undefined, derived.mermaidSource);
      mermaidDrawer.appendChild(pre);
    }
  };

  const renderXrefInspector = (node: XrefGraphNode | undefined, graph: XrefGraph) => {
    inspector.innerHTML = "";
    if (!node) {
      inspector.append(
        el("h2", "gp-inspector-title", "No passage selected"),
        el(
          "p",
          "gp-muted-note",
          "Click any passage node in the graph to inspect its verse text, marks, margin notes, chains, and provenance.",
        ),
      );
      return;
    }

    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    kicker.append(
      el("span", undefined, `${node.ref} · ${node.bookName} (${node.testament})`),
      el(
        "span",
        `gp-prov-badge is-${node.provenance}`,
        node.provenance === "ai"
          ? "proposed AI"
          : node.provenance === "verified"
            ? "human-verified"
            : node.provenance,
      ),
    );
    head.append(kicker, el("h2", "gp-inspector-title", node.label));

    const actionRow = el("div", "gp-actions-row");
    const openBtn = el("button", "gp-primary-btn", "Open in Reader");
    openBtn.type = "button";
    openBtn.onclick = () => {
      writeWorkspacePatch({ currentChapter: node.chapterRef });
      window.location.href = readerHrefForRef(node.ref);
    };

    const focusBtn = el(
      "button",
      `gp-pill-btn${state.hopScope === "1" ? " is-active" : ""}`,
      state.hopScope === "1" ? "Show all passages" : "Focus 1-hop",
    );
    focusBtn.type = "button";
    focusBtn.onclick = () => {
      state.hopScope = state.hopScope === "1" ? "all" : "1";
      renderAll();
    };

    actionRow.append(openBtn, focusBtn);
    head.append(actionRow);
    inspector.append(head);

    // Scripture text preview
    const scriptureSec = el("div", "gp-section");
    scriptureSec.append(el("h3", "gp-section-title", `Scripture (${state.translation})`));
    const verses = lookupPassageVerses(node.ref, state.translation, 4);
    if (verses.length > 0) {
      const box = el("div", "gp-scripture-box");
      for (const v of verses) {
        const p = el("div");
        p.append(el("span", "gp-vnum", v.label), document.createTextNode(v.text));
        box.append(p);
      }
      scriptureSec.append(box);
    } else {
      scriptureSec.append(
        el(
          "p",
          "gp-muted-note",
          `Passage text for ${node.ref} is outside the bundled demo chapters; canonical coordinates and links still resolve cleanly.`,
        ),
      );
    }
    inspector.append(scriptureSec);

    // Highlights / Marks
    if (node.marks.length > 0) {
      const marksSec = el("div", "gp-section");
      marksSec.append(el("h3", "gp-section-title", `Highlights (${node.marks.length})`));
      const list = el("div", "gp-list");
      for (const m of node.marks) {
        const isAi = classifyBlame(m.blame) === "ai";
        const card = el("div", `gp-card${isAi ? " is-ai" : ""}`);
        const text = el("div", "gp-card-text");
        const span = el("span", `gp-mark-quote gp-mark-${m.style}`, m.quote ?? `${m.style} mark on ${m.ref}`);
        text.append(span);
        const meta = el("div", "gp-card-meta");
        meta.append(
          el("span", undefined, m.tags.join(" ") || m.style),
          el("span", undefined, m.blame.verifiedBy ? `${m.blame.by} · verified ${m.blame.verifiedBy}` : m.blame.by),
        );
        card.append(text, meta);
        list.append(card);
      }
      marksSec.append(list);
      inspector.append(marksSec);
    }

    // Margin notes
    if (node.notes.length > 0) {
      const notesSec = el("div", "gp-section");
      notesSec.append(el("h3", "gp-section-title", `Margin Notes (${node.notes.length})`));
      const list = el("div", "gp-list");
      for (const n of node.notes) {
        const isAi = classifyBlame(n.blame) === "ai";
        const card = el("div", `gp-card${isAi ? " is-ai" : ""}`);
        const noteBody = el("div", "gp-card-text");
        appendTextWithAtRefs(noteBody, n.text);
        card.append(noteBody);
        const meta = el("div", "gp-card-meta");
        meta.append(
          el("span", undefined, n.tags.join(" ") || `line ${n.line}`),
          el("span", undefined, n.blame.verifiedBy ? `${n.blame.by} · verified` : n.blame.by),
        );
        card.append(meta);
        list.append(card);
      }
      notesSec.append(list);
      inspector.append(notesSec);
    }

    // Chains containing this passage
    if (node.chains.length > 0) {
      const chainSec = el("div", "gp-section");
      chainSec.append(el("h3", "gp-section-title", `Chains (${node.chains.length})`));
      const list = el("div", "gp-list");
      for (const ch of node.chains) {
        const card = el("div", "gp-card");
        const meta = el("div", "gp-card-meta");
        meta.append(el("span", undefined, ch.name), el("span", undefined, `${ch.rel} · ${ch.blame.by}`));
        const stops = el("div", "gp-chain-stops");
        ch.refs.forEach((r, idx) => {
          if (idx > 0) stops.append(el("span", "gp-link-meta", "→"));
          const chip = el("button", `gp-ref-chip${r === node.ref ? " is-current" : ""}`, r);
          chip.type = "button";
          chip.onclick = () => {
            const targetId = refToNodeId(r);
            if (graph.nodeById.has(targetId)) {
              state.selectedNodeId = targetId;
              syncSelectionClassesInSvg();
              renderInspectorAndDrawer();
            }
          };
          stops.append(chip);
        });
        card.append(meta, stops);
        list.append(card);
      }
      chainSec.append(list);
      inspector.append(chainSec);
    }

    // Outgoing & Incoming links (clickable to traverse graph!)
    const renderEdgeList = (title: string, edges: readonly typeof node.outgoing[number][], isOutgoing: boolean) => {
      if (edges.length === 0) return;
      const sec = el("div", "gp-section");
      sec.append(el("h3", "gp-section-title", `${title} (${edges.length})`));
      const list = el("div", "gp-list");
      for (const e of edges) {
        const otherRef = isOutgoing
          ? e.fromRef === node.ref
            ? e.toRef
            : e.fromRef
          : e.toRef === node.ref
            ? e.fromRef
            : e.toRef;
        const otherNode = graph.nodeByRef.get(otherRef);
        const row = el("button", "gp-link-row");
        row.type = "button";
        const arrow = e.bidirectional ? "↔" : isOutgoing ? "→" : "←";
        const left = el("span", "gp-link-ref", `${arrow} ${otherNode?.label ?? otherRef}`);
        const right = el(
          "span",
          "gp-link-meta",
          `${e.kind === "chain" ? `chain · ${e.rel}` : e.kind === "inline" ? "[[REF]]" : e.rel} · ${e.blame.by}`,
        );
        row.append(left, right);
        row.onclick = () => {
          const targetId = refToNodeId(otherRef);
          if (graph.nodeById.has(targetId)) {
            state.selectedNodeId = targetId;
            if (state.hopScope !== "all") {
              renderAll();
            } else {
              syncSelectionClassesInSvg();
              renderInspectorAndDrawer();
            }
          }
        };
        list.append(row);
      }
      sec.append(list);
      inspector.append(sec);
    };

    renderEdgeList("Outgoing Links", node.outgoing, true);
    renderEdgeList("Incoming Backlinks", node.incoming, false);
  };

  const renderHistoryInspector = (
    commit: HistoryCommitNode | undefined,
    derived: ReturnType<typeof computeDerived>,
  ) => {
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
    const badgeText = commit.isWorking
      ? "working tree"
      : commit.isHead
        ? "HEAD"
        : commit.isPreviewSample
          ? "preview sample"
          : `snapshot ${commit.index + 1}`;
    const badgeCls = commit.isHead ? "gp-prov-badge is-verified" : commit.isWorking ? "gp-prov-badge is-human" : "gp-prov-badge";
    kicker.append(
      el("span", undefined, `${commit.commitId} · ${formatCommitTime(commit.timestampSec)}`),
      el("span", badgeCls, badgeText),
    );
    head.append(kicker, el("h2", "gp-inspector-title", commit.message));

    if (!commit.isPreviewSample && derived.data.isWorkspace && !commit.isHead && !commit.isWorking) {
      const actions = el("div", "gp-actions-row");
      const restoreBtn = el("button", "gp-primary-btn", "Restore snapshot to Workspace");
      restoreBtn.type = "button";
      restoreBtn.onclick = () => {
        const updated = writeWorkspacePatch({
          source: commit.source,
          layers: commit.layers,
        });
        state.savedWorkspace = updated;
        showToast(`Restored "${commit.message}" to workspace`);
        renderAll();
      };
      actions.append(restoreBtn);
      head.append(actions);
    }
    inspector.append(head);

    // Stats grid with deltas
    const statGrid = el("div", "gp-stat-grid");
    const statItems: [string, number, number][] = [
      ["Marks", commit.stats.marks, commit.delta.marksDelta],
      ["Xrefs", commit.stats.xrefs, commit.delta.xrefsDelta],
      ["Notes", commit.stats.notes, commit.delta.notesDelta],
      ["Chains", commit.stats.chains, commit.delta.chainsDelta],
      ["Reads", commit.stats.reads, commit.delta.readsDelta],
      ["Lines", commit.stats.lines, commit.delta.addedLines - commit.delta.removedLines],
    ];
    for (const [lbl, val, delta] of statItems) {
      const cell = el("div", "gp-stat-cell");
      const valEl = el("div", "gp-stat-val", String(val));
      if (delta !== 0) {
        valEl.append(
          el("span", delta > 0 ? "gp-delta-pos" : "gp-delta-neg", `${delta > 0 ? "+" : ""}${delta}`),
        );
      }
      cell.append(valEl, el("span", "gp-stat-lbl", lbl));
      statGrid.append(cell);
    }
    inspector.append(statGrid);

    // Changed @REF passages (clickable to jump to Xrefs tab!)
    if (commit.delta.changedRefs.length > 0) {
      const refSec = el("div", "gp-section");
      refSec.append(el("h3", "gp-section-title", `Passages Touched (${commit.delta.changedRefs.length})`));
      const chips = el("div", "gp-chain-stops");
      for (const r of commit.delta.changedRefs) {
        const chip = el("button", "gp-ref-chip", r);
        chip.type = "button";
        chip.title = "Inspect this passage in Cross-References view";
        chip.onclick = () => {
          state.tab = "xrefs";
          state.selectedNodeId = refToNodeId(r);
          renderAll();
        };
        chips.append(chip);
      }
      refSec.append(chips);
      inspector.append(refSec);
    }

    // Diff / Full Snapshot viewer
    const diffSec = el("div", "gp-section");
    const diffHead = el("div", "gp-inspector-kicker");
    diffHead.append(
      el(
        "h3",
        "gp-section-title",
        state.showFullSnapshot
          ? `Full .leaf Snapshot (${commit.stats.lines} lines)`
          : `Diff vs Parent (+${commit.delta.addedLines} / −${commit.delta.removedLines})`,
      ),
    );
    const toggleViewBtn = el(
      "button",
      "gp-pill-btn",
      state.showFullSnapshot ? "Show diff" : "Full .leaf",
    );
    toggleViewBtn.type = "button";
    toggleViewBtn.onclick = () => {
      state.showFullSnapshot = !state.showFullSnapshot;
      renderInspectorAndDrawer();
    };
    diffHead.append(toggleViewBtn);
    diffSec.append(diffHead);

    const diffBox = el("div", "gp-diff-box");
    if (state.showFullSnapshot) {
      for (const line of commit.source.replace(/\r\n/g, "\n").split("\n")) {
        const row = el("div", "gp-diff-line gp-diff-ctx");
        appendTextWithAtRefs(row, line || " ");
        diffBox.append(row);
      }
    } else {
      // Show changed lines with 2 lines of context around each change
      const changedIndices = new Set<number>();
      commit.diff.forEach((d, idx) => {
        if (d.kind !== "context") {
          for (let k = Math.max(0, idx - 2); k <= Math.min(commit.diff.length - 1, idx + 2); k++) {
            changedIndices.add(k);
          }
        }
      });

      if (changedIndices.size === 0) {
        diffBox.append(el("div", "gp-diff-line gp-diff-ctx", "No text changes from previous snapshot."));
      } else {
        let lastPrinted = -1;
        for (let idx = 0; idx < commit.diff.length; idx++) {
          if (!changedIndices.has(idx)) continue;
          if (lastPrinted !== -1 && idx > lastPrinted + 1) {
            diffBox.append(el("div", "gp-diff-line gp-diff-ctx", "···"));
          }
          const d = commit.diff[idx];
          const prefix = d.kind === "add" ? "+ " : d.kind === "del" ? "− " : "  ";
          const cls =
            d.kind === "add"
              ? "gp-diff-line gp-diff-add"
              : d.kind === "del"
                ? "gp-diff-line gp-diff-del"
                : "gp-diff-line gp-diff-ctx";
          const row = el("div", cls);
          appendTextWithAtRefs(row, `${prefix}${d.text}`);
          diffBox.append(row);
          lastPrinted = idx;
        }
      }
    }
    diffSec.append(diffBox);
    inspector.append(diffSec);
  };

  const renderInspectorAndDrawer = () => {
    const derived = computeDerived();
    renderFooterAndDrawer(derived);
    if (state.tab === "xrefs") {
      const node = state.selectedNodeId ? derived.xrefGraph.nodeById.get(state.selectedNodeId) : undefined;
      renderXrefInspector(node, derived.xrefGraph);
    } else {
      const commit = state.selectedCommitId
        ? derived.historyGraph.commitById.get(state.selectedCommitId)
        : undefined;
      renderHistoryInspector(commit, derived);
    }
  };

  const renderAll = () => {
    const derived = computeDerived();
    renderTopbar();
    renderToolbar(derived);
    renderGraphSvg(derived);
    renderFooterAndDrawer(derived);
    if (state.tab === "xrefs") {
      const node = state.selectedNodeId ? derived.xrefGraph.nodeById.get(state.selectedNodeId) : undefined;
      renderXrefInspector(node, derived.xrefGraph);
    } else {
      const commit = state.selectedCommitId
        ? derived.historyGraph.commitById.get(state.selectedCommitId)
        : undefined;
      renderHistoryInspector(commit, derived);
    }
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.showMermaidDrawer) {
        state.showMermaidDrawer = false;
        renderInspectorAndDrawer();
      } else if (state.tab === "xrefs" && state.hopScope !== "all") {
        state.hopScope = "all";
        renderAll();
      }
    }
  });

  renderAll();
}
