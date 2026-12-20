/**
 * Zero-dependency HTML5 `<canvas>` Obsidian-style whole-work Scripture Atlas renderer.
 *
 * Renders pre-built `.graph.json` or live Rust WASM `LeafAtlas` topologies across:
 *   - 3 granularities: `books` (up to 85), `chapters` (up to ~1,250), `passages` (top hotspots)
 *   - 2 deterministic layouts: `constellation` (canonical-seeded force layout) & `ring` (Gen -> Rev arc)
 *
 * Designed for 60 fps pan/zoom, crisp HiDPI Paper & Ink typography, O(1) hover/select
 * neighborhood illumination, collision-free progressive labels, and 1-click PNG export.
 */

import type {
  AtlasBookNode,
  AtlasChapterNode,
  AtlasEdgeTuple,
  AtlasPassageNode,
  LeafAtlas,
} from "../core/parser";

export type AtlasGranularity = "books" | "chapters" | "passages";
export type AtlasLayoutMode = "constellation" | "ring";

export interface AtlasRenderNode {
  readonly idx: number;
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly book: string;
  readonly chapterRef: string | null;
  readonly chapterNum: number;
  readonly testament: "OT" | "NT" | "DC";
  readonly order: number;
  readonly notes: number;
  readonly marks: number;
  readonly inDeg: number;
  readonly outDeg: number;
  readonly score: number;
  readonly prov: "h" | "v" | "a" | "s";
  readonly topChild: string | null;
  readonly cx: number;
  readonly cy: number;
  x: number;
  y: number;
  radius: number;
  ringAngle: number;
}

export interface AtlasPreparedLayer {
  readonly granularity: AtlasGranularity;
  readonly nodes: readonly AtlasRenderNode[];
  readonly nodeById: ReadonlyMap<string, AtlasRenderNode>;
  readonly edges: readonly AtlasEdgeTuple[];
  readonly neighbors: readonly ReadonlySet<number>[];
  readonly outEdges: readonly (readonly { readonly to: number; readonly weight: number; readonly kindMask: number }[])[];
  readonly inEdges: readonly (readonly { readonly from: number; readonly weight: number; readonly kindMask: number }[])[];
  readonly rankedIndices: readonly number[];
  readonly totalPassages: number;
}

export function prepareAtlasLayer(
  atlas: LeafAtlas,
  granularity: AtlasGranularity,
  layout: AtlasLayoutMode,
): AtlasPreparedLayer {
  let rawNodes: readonly (AtlasBookNode | AtlasChapterNode | AtlasPassageNode)[];
  let edges: readonly AtlasEdgeTuple[];
  let totalPassages = atlas.passages.total;

  if (granularity === "books") {
    rawNodes = atlas.books.nodes;
    edges = atlas.books.edges;
  } else if (granularity === "chapters") {
    rawNodes = atlas.chapters.nodes;
    edges = atlas.chapters.edges;
  } else {
    rawNodes = atlas.passages.nodes;
    edges = atlas.passages.edges;
  }

  const n = rawNodes.length;
  let maxScore = 1;
  for (const rn of rawNodes) {
    if (rn.sc > maxScore) maxScore = rn.sc;
  }

  const nodes: AtlasRenderNode[] = [];
  const nodeById = new Map<string, AtlasRenderNode>();

  // Count OT vs NT nodes so Bible Ring leaves a clean visual meridian between Malachi and Matthew
  let otCount = 0;
  let ntCount = 0;
  for (const rn of rawNodes) {
    if (rn.t === "OT") otCount++;
    else if (rn.t === "NT") ntCount++;
  }
  const hasBothTestaments = otCount > 0 && ntCount > 0;
  const ringGap = hasBothTestaments ? 0.14 : 0.04;
  const usableArc = Math.PI * 2 - (hasBothTestaments ? ringGap * 2 : ringGap);

  let otSeen = 0;
  let ntSeen = 0;
  let dcSeen = 0;
  const dcCount = Math.max(0, n - otCount - ntCount);
  const otFrac = n > 0 ? otCount / n : 0.5;
  const ntFrac = n > 0 ? ntCount / n : 0.5;

  for (let i = 0; i < n; i++) {
    const rn = rawNodes[i];
    const norm = Math.sqrt(rn.sc / maxScore);
    const radius =
      granularity === "books"
        ? 6.5 + norm * 16.5
        : n <= 160
          ? 4.5 + norm * 12.5
          : 2.8 + norm * 11.5;

    let angle: number;
    if (hasBothTestaments) {
      if (rn.t === "OT") {
        // Left semicircle clockwise from top-left to bottom-left
        const otSpan = usableArc * otFrac;
        const t = otCount <= 1 ? 0.5 : otSeen / (otCount - 1);
        angle = -Math.PI / 2 - ringGap / 2 - t * otSpan;
        otSeen++;
      } else if (rn.t === "NT") {
        // Right semicircle clockwise from top-right to bottom-right
        const ntSpan = usableArc * ntFrac;
        const t = ntCount <= 1 ? 0.5 : ntSeen / (ntCount - 1);
        angle = -Math.PI / 2 + ringGap / 2 + t * ntSpan;
        ntSeen++;
      } else {
        const t = dcCount <= 1 ? 0.5 : dcSeen / (dcCount - 1);
        angle = Math.PI / 2 + (t - 0.5) * 0.25;
        dcSeen++;
      }
    } else {
      const t = n <= 1 ? 0 : i / n;
      angle = -Math.PI / 2 + t * Math.PI * 2;
    }

    const ringR = 820;
    const rx = Math.cos(angle) * ringR;
    const ry = Math.sin(angle) * ringR;

    const isBook = granularity === "books";
    const isChapter = granularity === "chapters";
    const bookCode = isBook
      ? rn.id
      : (rn as AtlasChapterNode | AtlasPassageNode).b;
    const chapterRef = isBook
      ? ((rn as AtlasBookNode).top ?? null)
      : isChapter
        ? rn.id
        : (rn as AtlasPassageNode).ch;
    const chapterNum = isChapter ? (rn as AtlasChapterNode).ch : 0;
    const shortLabel = isBook ? (rn as AtlasBookNode).s : rn.l;
    const topChild = isBook
      ? ((rn as AtlasBookNode).top ?? null)
      : isChapter
        ? ((rn as AtlasChapterNode).top ?? null)
        : null;

    const node: AtlasRenderNode = {
      idx: i,
      id: rn.id,
      label: rn.l,
      shortLabel,
      book: bookCode,
      chapterRef,
      chapterNum,
      testament: rn.t,
      order: rn.o,
      notes: rn.n,
      marks: rn.m,
      inDeg: rn.in,
      outDeg: rn.out,
      score: rn.sc,
      prov: rn.p,
      topChild,
      cx: rn.x,
      cy: rn.y,
      x: layout === "ring" ? rx : rn.x,
      y: layout === "ring" ? ry : rn.y,
      radius,
      ringAngle: angle,
    };
    nodes.push(node);
    nodeById.set(node.id, node);
  }

  const neighbors: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const outEdges: { to: number; weight: number; kindMask: number }[][] = Array.from(
    { length: n },
    () => [],
  );
  const inEdges: { from: number; weight: number; kindMask: number }[][] = Array.from(
    { length: n },
    () => [],
  );

  for (const [u, v, w, mask] of edges) {
    if (u < 0 || v < 0 || u >= n || v >= n || u === v) continue;
    neighbors[u].add(v);
    neighbors[v].add(u);
    outEdges[u].push({ to: v, weight: w, kindMask: mask });
    inEdges[v].push({ from: u, weight: w, kindMask: mask });
  }
  for (let i = 0; i < n; i++) {
    outEdges[i].sort((a, b) => b.weight - a.weight || nodes[b.to].score - nodes[a.to].score);
    inEdges[i].sort((a, b) => b.weight - a.weight || nodes[b.from].score - nodes[a.from].score);
  }

  const rankedIndices = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => nodes[b].score - nodes[a].score || nodes[a].order - nodes[b].order,
  );

  return {
    granularity,
    nodes,
    nodeById,
    edges,
    neighbors,
    outEdges,
    inEdges,
    rankedIndices,
    totalPassages,
  };
}

export function computeAtlasNodeScreenRadius(
  nodeRadius: number,
  scale: number,
  fitScale: number,
  forExport = false,
): number {
  const zoomRel = Math.max(0.45, Math.min(2.6, Math.sqrt(scale / Math.max(0.15, fitScale))));
  return Math.max(2.1, nodeRadius * (forExport ? 1.15 : 0.62 * zoomRel));
}

/**
 * Screen-space Voronoi hit test for Atlas nodes:
 * - Covers each node's full rendered circle plus a generous magnetic hover halo
 *   (`max(visualR + magneticPadPx, minHitPx)` in CSS pixels).
 * - Picks the closest node to the cursor (direct hits inside a node always beat outer halos;
 *   otherwise minimizes edge distance `max(0, centerDist - visualR)` with center distance tiebreak).
 * - Returns `null` outside every node's capture radius so clicking empty canvas still deselects.
 */
export function findClosestAtlasNode(
  nodes: readonly AtlasRenderNode[],
  sx: number,
  sy: number,
  panX: number,
  panY: number,
  scale: number,
  fitScale: number,
  options: { readonly magneticPadPx?: number; readonly minHitPx?: number } = {},
): AtlasRenderNode | null {
  const magneticPadPx = options.magneticPadPx ?? 16;
  const minHitPx = options.minHitPx ?? 24;
  let best: AtlasRenderNode | null = null;
  let bestEdgeDist = Infinity;
  let bestCenterDist = Infinity;

  for (const nd of nodes) {
    const nx = nd.x * scale + panX;
    const ny = nd.y * scale + panY;
    const visualR = computeAtlasNodeScreenRadius(nd.radius, scale, fitScale, false);
    const captureR = Math.max(visualR + magneticPadPx, minHitPx);
    const dx = sx - nx;
    const dy = sy - ny;
    if (Math.abs(dx) > captureR || Math.abs(dy) > captureR) continue;
    const centerDist = Math.hypot(dx, dy);
    if (centerDist > captureR) continue;
    const edgeDist = Math.max(0, centerDist - visualR);
    if (
      edgeDist < bestEdgeDist - 0.001 ||
      (Math.abs(edgeDist - bestEdgeDist) <= 0.001 && centerDist < bestCenterDist)
    ) {
      bestEdgeDist = edgeDist;
      bestCenterDist = centerDist;
      best = nd;
    }
  }
  return best;
}

interface AtlasPalette {
  readonly bg: string;
  readonly ot: string;
  readonly nt: string;
  readonly dc: string;
  readonly selected: string;
  readonly selectedHalo: string;
  readonly stroke: string;
  readonly edgeBase: string;
  readonly edgeStrong: string;
  readonly edgeOut: string;
  readonly edgeIn: string;
  readonly labelInk: string;
  readonly labelHalo: string;
  readonly labelMuted: string;
  readonly pillBg: string;
  readonly pillBorder: string;
  readonly ringGuide: string;
}

function paletteForTheme(theme: "paper" | "ink"): AtlasPalette {
  if (theme === "ink") {
    return {
      bg: "#1B1A18",
      ot: "#D4AF5A",
      nt: "#84A4C4",
      dc: "#A98BC7",
      selected: "#DC5E47",
      selectedHalo: "rgba(220, 94, 71, 0.28)",
      stroke: "#1B1A18",
      edgeBase: "rgba(242, 237, 226, 0.085)",
      edgeStrong: "rgba(242, 237, 226, 0.22)",
      edgeOut: "rgba(220, 94, 71, 0.72)",
      edgeIn: "rgba(212, 175, 90, 0.68)",
      labelInk: "#F2EDE2",
      labelHalo: "rgba(20, 19, 17, 0.96)",
      labelMuted: "rgba(242, 237, 226, 0.90)",
      pillBg: "rgba(37, 35, 32, 0.95)",
      pillBorder: "rgba(242, 237, 226, 0.16)",
      ringGuide: "rgba(242, 237, 226, 0.07)",
    };
  }
  return {
    bg: "#FAF8F1",
    ot: "#B8933B",
    nt: "#4B647D",
    dc: "#6B4C8A",
    selected: "#C33D29",
    selectedHalo: "rgba(195, 61, 41, 0.20)",
    stroke: "#FAF8F1",
    edgeBase: "rgba(26, 26, 26, 0.065)",
    edgeStrong: "rgba(26, 26, 26, 0.18)",
    edgeOut: "rgba(195, 61, 41, 0.66)",
    edgeIn: "rgba(166, 125, 36, 0.62)",
    labelInk: "#1A1A1A",
    labelHalo: "rgba(250, 248, 241, 0.96)",
    labelMuted: "rgba(26, 26, 26, 0.80)",
    pillBg: "rgba(250, 248, 241, 0.96)",
    pillBorder: "rgba(26, 26, 26, 0.14)",
    ringGuide: "rgba(26, 26, 26, 0.06)",
  };
}

export interface AtlasCanvasOptions {
  readonly onSelectNode: (node: AtlasRenderNode | null) => void;
  readonly onDrillDown: (node: AtlasRenderNode) => void;
  readonly onZoomChange?: (zoomPct: number) => void;
}

export class AtlasCanvasController {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layer: AtlasPreparedLayer | null = null;
  private layout: AtlasLayoutMode = "constellation";
  private theme: "paper" | "ink" = "paper";
  private selectedId: string | null = null;
  private hoveredIdx: number | null = null;
  private query = "";
  private bookFilter: string | null = null;
  private matchedIndices: Set<number> | null = null;

  private width = 800;
  private height = 560;
  private dpr = 1;
  private panX = 0;
  private panY = 0;
  private scale = 0.35;
  private fitScale = 0.35;

  private dragging = false;
  private dragMoved = 0;
  private lastClientX = 0;
  private lastClientY = 0;
  private activePointerId: number | null = null;
  private rafPending = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(private readonly host: HTMLElement, private readonly opts: AtlasCanvasOptions) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "gp-atlas-canvas";
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Interactive Scripture cross-reference atlas");
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable");
    this.ctx = ctx;

    host.appendChild(this.canvas);
    this.bindEvents();
    this.syncSize();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        const hadLayer = this.layer !== null;
        this.syncSize();
        if (hadLayer) this.scheduleDraw();
      });
      this.resizeObserver.observe(host);
    }
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.canvas.remove();
  }

  setTheme(theme: "paper" | "ink"): void {
    if (this.theme === theme) return;
    this.theme = theme;
    this.scheduleDraw();
  }

  setData(
    layer: AtlasPreparedLayer,
    layout: AtlasLayoutMode,
    options: { readonly resetView?: boolean; readonly selectedId?: string | null } = {},
  ): void {
    const layoutChanged = this.layout !== layout;
    const granChanged = this.layer?.granularity !== layer.granularity;
    this.layer = layer;
    this.layout = layout;
    this.hoveredIdx = null;
    if (options.selectedId !== undefined) {
      this.selectedId = options.selectedId;
    }
    this.recomputeMatches();
    this.syncSize();
    if (options.resetView || layoutChanged || granChanged) {
      this.fit();
    } else {
      this.scheduleDraw();
    }
  }

  setSelectedId(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.scheduleDraw();
  }

  setFilters(query: string, bookFilter: string | null): void {
    const qNorm = query.trim().toLowerCase();
    if (this.query === qNorm && this.bookFilter === bookFilter) return;
    this.query = qNorm;
    this.bookFilter = bookFilter;
    this.recomputeMatches();
    this.scheduleDraw();
  }

  centerOnNode(id: string, targetScale?: number): void {
    const node = this.layer?.nodeById.get(id);
    if (!node) return;
    if (targetScale !== undefined) {
      this.scale = Math.max(0.14, Math.min(8, targetScale));
    } else if (this.scale < this.fitScale * 1.45) {
      this.scale = Math.min(3.2, this.fitScale * 1.85);
    }
    this.panX = this.width / 2 - node.x * this.scale;
    this.panY = this.height / 2 - node.y * this.scale;
    this.notifyZoom();
    this.scheduleDraw();
  }

  fit(): void {
    this.syncSize();
    const layer = this.layer;
    if (!layer || layer.nodes.length === 0) {
      this.scale = 1;
      this.fitScale = 1;
      this.panX = this.width / 2;
      this.panY = this.height / 2;
      this.notifyZoom();
      this.scheduleDraw();
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const nd of layer.nodes) {
      if (nd.x < minX) minX = nd.x;
      if (nd.x > maxX) maxX = nd.x;
      if (nd.y < minY) minY = nd.y;
      if (nd.y > maxY) maxY = nd.y;
    }
    const spanX = Math.max(240, maxX - minX + 180);
    const spanY = Math.max(240, maxY - minY + 180);
    const pad = 44;
    const availW = Math.max(120, this.width - pad * 2);
    const availH = Math.max(120, this.height - pad * 2);
    this.fitScale = Math.max(0.14, Math.min(2.2, Math.min(availW / spanX, availH / spanY)));
    this.scale = this.fitScale;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    this.panX = this.width / 2 - midX * this.scale;
    this.panY = this.height / 2 - midY * this.scale;
    this.notifyZoom();
    this.scheduleDraw();
  }

  zoomAt(factor: number, clientX?: number, clientY?: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX !== undefined ? clientX - rect.left : this.width / 2;
    const sy = clientY !== undefined ? clientY - rect.top : this.height / 2;
    const nextScale = Math.max(0.12, Math.min(10, this.scale * factor));
    const ratio = nextScale / this.scale;
    this.panX = sx - (sx - this.panX) * ratio;
    this.panY = sy - (sy - this.panY) * ratio;
    this.scale = nextScale;
    this.notifyZoom();
    this.scheduleDraw();
  }

  getZoomPercent(): number {
    if (this.fitScale <= 0) return 100;
    return Math.round((this.scale / this.fitScale) * 100);
  }

  /** Renders a crisp 2400x1500 standalone editorial PNG for sharing or saving. */
  exportPngDataUrl(title: string, subtitle: string): string | null {
    if (!this.layer) return null;
    const outW = 2400;
    const outH = 1500;
    const off = document.createElement("canvas");
    off.width = outW;
    off.height = outH;
    const ctx = off.getContext("2d");
    if (!ctx) return null;

    const pal = paletteForTheme(this.theme);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, outW, outH);

    // Compute clean fit inside export frame leaving quiet bottom caption margin
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const nd of this.layer.nodes) {
      if (nd.x < minX) minX = nd.x;
      if (nd.x > maxX) maxX = nd.x;
      if (nd.y < minY) minY = nd.y;
      if (nd.y > maxY) maxY = nd.y;
    }
    const spanX = Math.max(240, maxX - minX + 200);
    const spanY = Math.max(240, maxY - minY + 200);
    const exScale = Math.min((outW - 180) / spanX, (outH - 220) / spanY);
    const exPanX = outW / 2 - ((minX + maxX) / 2) * exScale;
    const exPanY = (outH - 60) / 2 - ((minY + maxY) / 2) * exScale;

    this.drawInto(ctx, outW, outH, exPanX, exPanY, exScale, true);

    // Quiet editorial colophon in bottom-left
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.font = '600 32px Newsreader, Georgia, serif';
    ctx.fillStyle = pal.labelInk;
    ctx.fillText(title, 64, outH - 68);
    ctx.font = '400 21px "Source Sans 3", -apple-system, sans-serif';
    ctx.fillStyle = pal.labelMuted;
    ctx.fillText(`${subtitle} · interleaf.bible/graph`, 64, outH - 36);
    ctx.restore();

    return off.toDataURL("image/png");
  }

  private notifyZoom(): void {
    this.opts.onZoomChange?.(this.getZoomPercent());
  }

  private recomputeMatches(): void {
    const layer = this.layer;
    if (!layer || (!this.query && !this.bookFilter)) {
      this.matchedIndices = null;
      return;
    }
    const set = new Set<number>();
    for (const nd of layer.nodes) {
      if (this.bookFilter && nd.book !== this.bookFilter) continue;
      if (this.query) {
        const hay = `${nd.id} ${nd.label} ${nd.shortLabel} ${nd.book}`.toLowerCase();
        if (!hay.includes(this.query)) continue;
      }
      set.add(nd.idx);
    }
    this.matchedIndices = set;
  }

  private syncSize(): void {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 800));
    const h = Math.max(260, Math.round(rect.height || 520));
    const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
  }

  private hitTest(sx: number, sy: number): AtlasRenderNode | null {
    const layer = this.layer;
    if (!layer) return null;
    return findClosestAtlasNode(layer.nodes, sx, sy, this.panX, this.panY, this.scale, this.fitScale);
  }

  private bindEvents(): void {
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = 0;
      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
      this.activePointerId = e.pointerId;
    });

    this.canvas.addEventListener("pointermove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.dragging && this.activePointerId === e.pointerId) {
        const dx = e.clientX - this.lastClientX;
        const dy = e.clientY - this.lastClientY;
        this.lastClientX = e.clientX;
        this.lastClientY = e.clientY;
        this.dragMoved += Math.hypot(dx, dy);
        if (this.dragMoved > 3) {
          this.canvas.classList.add("is-dragging");
          if (!this.canvas.hasPointerCapture?.(e.pointerId)) {
            this.canvas.setPointerCapture?.(e.pointerId);
          }
          this.panX += dx;
          this.panY += dy;
          this.scheduleDraw();
        }
        return;
      }

      const hit = this.hitTest(sx, sy);
      const nextIdx = hit ? hit.idx : null;
      if (nextIdx !== this.hoveredIdx) {
        this.hoveredIdx = nextIdx;
        this.canvas.style.cursor = hit ? "pointer" : "grab";
        this.scheduleDraw();
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (!this.dragging || this.activePointerId !== e.pointerId) return;
      this.dragging = false;
      this.activePointerId = null;
      this.canvas.classList.remove("is-dragging");
      if (this.canvas.hasPointerCapture?.(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener("pointerleave", () => {
      if (this.hoveredIdx !== null) {
        this.hoveredIdx = null;
        this.scheduleDraw();
      }
    });

    this.canvas.addEventListener("click", (e) => {
      if (this.dragMoved > 6) {
        this.dragMoved = 0;
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const hit = this.hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        this.selectedId = hit.id;
        this.scheduleDraw();
        this.opts.onSelectNode(hit);
      } else if (this.selectedId !== null) {
        this.selectedId = null;
        this.scheduleDraw();
        this.opts.onSelectNode(null);
      }
    });

    this.canvas.addEventListener("dblclick", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const hit = this.hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        this.opts.onDrillDown(hit);
      } else {
        this.fit();
      }
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022)), e.clientX, e.clientY);
      },
      { passive: false },
    );
  }

  private scheduleDraw(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.draw();
    });
  }

  private draw(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawInto(ctx, this.width, this.height, this.panX, this.panY, this.scale, false);
    ctx.restore();
  }

  private drawInto(
    ctx: CanvasRenderingContext2D,
    viewW: number,
    viewH: number,
    panX: number,
    panY: number,
    scale: number,
    forExport: boolean,
  ): void {
    const layer = this.layer;
    if (!layer || layer.nodes.length === 0) return;

    const pal = paletteForTheme(this.theme);
    const nodes = layer.nodes;
    const edges = layer.edges;

    const selectedNode = !forExport && this.selectedId ? (layer.nodeById.get(this.selectedId) ?? null) : null;
    const hoveredNode = !forExport && this.hoveredIdx !== null ? (nodes[this.hoveredIdx] ?? null) : null;
    const focusNode = hoveredNode ?? selectedNode;
    const focusIdx = focusNode?.idx ?? null;
    const focusNeighbors = focusIdx !== null ? layer.neighbors[focusIdx] : null;
    const matches = !forExport ? this.matchedIndices : null;

    const toSx = (wx: number) => wx * scale + panX;
    const toSy = (wy: number) => wy * scale + panY;

    // Subtle canonical guide circle in Ring mode
    if (this.layout === "ring") {
      ctx.save();
      ctx.beginPath();
      ctx.arc(toSx(0), toSy(0), 820 * scale, 0, Math.PI * 2);
      ctx.strokeStyle = pal.ringGuide;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    // 1. Draw background edges cleanly in batched strokes for 60 fps on 12,000+ edges
    const maxBgEdges = edges.length > 4500 ? 3200 : edges.length;
    const bgAlpha = focusIdx !== null ? 0.22 : matches ? 0.20 : 1.0;

    if (maxBgEdges > 0) {
      ctx.save();
      ctx.globalAlpha = bgAlpha;
      ctx.lineCap = "round";

      // Light base edge pass
      ctx.beginPath();
      ctx.strokeStyle = pal.edgeBase;
      ctx.lineWidth = Math.max(0.55, Math.min(1.2, 0.85 * Math.sqrt(scale / Math.max(0.15, this.fitScale))));
      const cx0 = toSx(0);
      const cy0 = toSy(0);

      for (let i = 0; i < maxBgEdges; i++) {
        const [u, v, w] = edges[i];
        if (focusIdx !== null && (u === focusIdx || v === focusIdx)) continue;
        if (w >= 4 && edges.length > 200) continue; // drawn in strong pass
        const a = nodes[u];
        const b = nodes[v];
        if (!a || !b) continue;
        const ax = toSx(a.x);
        const ay = toSy(a.y);
        const bx = toSx(b.x);
        const by = toSy(b.y);
        if (
          (ax < -80 && bx < -80) ||
          (ax > viewW + 80 && bx > viewW + 80) ||
          (ay < -80 && by < -80) ||
          (ay > viewH + 80 && by > viewH + 80)
        ) {
          continue;
        }
        ctx.moveTo(ax, ay);
        if (this.layout === "ring") {
          ctx.quadraticCurveTo(cx0, cy0, bx, by);
        } else {
          const mx = (ax + bx) * 0.5 - (by - ay) * 0.08;
          const my = (ay + by) * 0.5 + (bx - ax) * 0.08;
          ctx.quadraticCurveTo(mx, my, bx, by);
        }
      }
      ctx.stroke();

      // Stronger multi-link highway edges
      if (edges.length > 200) {
        ctx.beginPath();
        ctx.strokeStyle = pal.edgeStrong;
        ctx.lineWidth = Math.max(0.9, Math.min(1.8, 1.15 * Math.sqrt(scale / Math.max(0.15, this.fitScale))));
        for (let i = 0; i < maxBgEdges; i++) {
          const [u, v, w] = edges[i];
          if (w < 4) continue;
          if (focusIdx !== null && (u === focusIdx || v === focusIdx)) continue;
          const a = nodes[u];
          const b = nodes[v];
          if (!a || !b) continue;
          const ax = toSx(a.x);
          const ay = toSy(a.y);
          const bx = toSx(b.x);
          const by = toSy(b.y);
          ctx.moveTo(ax, ay);
          if (this.layout === "ring") {
            ctx.quadraticCurveTo(cx0, cy0, bx, by);
          } else {
            const mx = (ax + bx) * 0.5 - (by - ay) * 0.08;
            const my = (ay + by) * 0.5 + (bx - ax) * 0.08;
            ctx.quadraticCurveTo(mx, my, bx, by);
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Draw illuminated neighborhood edges for the focused/selected node
    if (focusIdx !== null) {
      const fNode = nodes[focusIdx];
      const fx = toSx(fNode.x);
      const fy = toSy(fNode.y);
      const cx0 = toSx(0);
      const cy0 = toSy(0);

      const drawFocusList = (
        list: readonly { readonly target: number; readonly weight: number }[],
        stroke: string,
      ) => {
        if (list.length === 0) return;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineCap = "round";
        for (const item of list.slice(0, 140)) {
          const other = nodes[item.target];
          if (!other) continue;
          const ox = toSx(other.x);
          const oy = toSy(other.y);
          ctx.beginPath();
          ctx.lineWidth = Math.min(3.2, 1.15 + Math.log1p(item.weight) * 0.55);
          ctx.moveTo(fx, fy);
          if (this.layout === "ring") {
            ctx.quadraticCurveTo(cx0, cy0, ox, oy);
          } else {
            const mx = (fx + ox) * 0.5 - (oy - fy) * 0.11;
            const my = (fy + oy) * 0.5 + (ox - fx) * 0.11;
            ctx.quadraticCurveTo(mx, my, ox, oy);
          }
          ctx.stroke();
        }
        ctx.restore();
      };

      drawFocusList(
        layer.inEdges[focusIdx].map((e) => ({ target: e.from, weight: e.weight })),
        pal.edgeIn,
      );
      drawFocusList(
        layer.outEdges[focusIdx].map((e) => ({ target: e.to, weight: e.weight })),
        pal.edgeOut,
      );
    }

    // 3. Draw nodes (dimmed background nodes first, then bright neighborhood + selected on top)
    const drawNode = (nd: AtlasRenderNode, alpha: number, highlight: "none" | "neighbor" | "focus") => {
      const sx = toSx(nd.x);
      const sy = toSy(nd.y);
      const r = computeAtlasNodeScreenRadius(nd.radius, scale, this.fitScale, forExport);
      if (sx + r < -20 || sx - r > viewW + 20 || sy + r < -20 || sy - r > viewH + 20) return;

      ctx.save();
      ctx.globalAlpha = alpha;
      if (highlight === "focus") {
        ctx.beginPath();
        ctx.arc(sx, sy, r + (forExport ? 10 : 6), 0, Math.PI * 2);
        ctx.fillStyle = pal.selectedHalo;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle =
        highlight === "focus"
          ? pal.selected
          : nd.testament === "NT"
            ? pal.nt
            : nd.testament === "DC"
              ? pal.dc
              : pal.ot;
      ctx.fill();
      if (r >= 3.2 || highlight !== "none") {
        ctx.lineWidth = highlight === "focus" ? 2 : 1;
        ctx.strokeStyle = pal.stroke;
        ctx.stroke();
      }
      ctx.restore();
    };

    const topLayer: AtlasRenderNode[] = [];
    for (const nd of nodes) {
      const isSelected = selectedNode?.idx === nd.idx;
      const isHovered = hoveredNode?.idx === nd.idx;
      const isNeighbor = focusNeighbors?.has(nd.idx) ?? false;
      const isMatched = matches ? matches.has(nd.idx) : true;

      if (isSelected || isHovered || isNeighbor || (matches && isMatched)) {
        topLayer.push(nd);
        continue;
      }
      const alpha = focusIdx !== null ? 0.14 : matches ? 0.12 : 0.86;
      drawNode(nd, alpha, "none");
    }

    for (const nd of topLayer) {
      const isFocus = selectedNode?.idx === nd.idx || hoveredNode?.idx === nd.idx;
      drawNode(nd, 1, isFocus ? "focus" : "neighbor");
    }

    // 4. Progressive collision-free labels (generous air + 1 landmark per book at overview zoom!)
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const collides = (x0: number, y0: number, x1: number, y1: number) => {
      for (const b of placed) {
        if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) return true;
      }
      return false;
    };

    const zoomFactor = scale / Math.max(0.15, this.fitScale);
    const isOverviewZoom = !forExport && zoomFactor < 1.35;

    const labelCandidates: { node: AtlasRenderNode; priority: number }[] = [];
    if (hoveredNode) labelCandidates.push({ node: hoveredNode, priority: 3 });
    if (selectedNode && selectedNode.idx !== hoveredNode?.idx) {
      labelCandidates.push({ node: selectedNode, priority: 3 });
    }
    if (focusIdx !== null && focusNeighbors) {
      const neighSorted = [...focusNeighbors].sort((a, b) => nodes[b].score - nodes[a].score);
      for (const ni of neighSorted.slice(0, 14)) {
        labelCandidates.push({ node: nodes[ni], priority: 2 });
      }
    }
    if (matches) {
      const mSorted = [...matches].sort((a, b) => nodes[b].score - nodes[a].score);
      for (const mi of mSorted.slice(0, 24)) {
        labelCandidates.push({ node: nodes[mi], priority: 2 });
      }
    }
    const maxGeneralLabels =
      forExport
        ? layer.granularity === "books"
          ? 56
          : 28
        : layer.granularity === "books"
          ? Math.min(60, Math.round(32 * Math.max(1, zoomFactor)))
          : isOverviewZoom
            ? 14
            : Math.min(72, Math.round(16 * zoomFactor));

    // At overview zoom in Chapters/Passages mode, pick at most 1 landmark per book first so
    // dense clusters (like 20 Deuteronomy verses) never pile overlapping labels on top of each other,
    // while scanning the full ranked list so outer continents still get balanced landmarks.
    if (focusIdx === null && !matches) {
      const seenOverviewBooks = new Set<string>();
      const primaryPool: number[] = [];
      const secondaryPool: number[] = [];
      for (const idx of layer.rankedIndices) {
        const bk = nodes[idx].book;
        if (isOverviewZoom && layer.granularity !== "books") {
          if (!seenOverviewBooks.has(bk)) {
            seenOverviewBooks.add(bk);
            primaryPool.push(idx);
          } else {
            secondaryPool.push(idx);
          }
        } else {
          primaryPool.push(idx);
        }
      }
      for (const idx of primaryPool) labelCandidates.push({ node: nodes[idx], priority: 1 });
      if (!isOverviewZoom) {
        for (const idx of secondaryPool) labelCandidates.push({ node: nodes[idx], priority: 1 });
      }
    }

    const seenLabel = new Set<number>();
    let generalPlaced = 0;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";

    const baseFontPx = forExport ? 18 : 11.5;
    const padX = isOverviewZoom ? 16 : 8;
    const padY = isOverviewZoom ? 12 : 6;

    for (const cand of labelCandidates) {
      if (cand.priority === 1 && generalPlaced >= maxGeneralLabels) continue;
      const nd = cand.node;
      if (seenLabel.has(nd.idx)) continue;
      seenLabel.add(nd.idx);

      const sx = toSx(nd.x);
      const sy = toSy(nd.y);
      const r = Math.max(2.4, computeAtlasNodeScreenRadius(nd.radius, scale, this.fitScale, forExport));
      if (sx < 24 || sx > viewW - 24 || sy < 16 || sy > viewH - 26) continue;

      const text =
        layer.granularity === "books" && cand.priority < 3 && zoomFactor < 1.4
          ? nd.shortLabel
          : nd.label;
      const fontSize = cand.priority === 3 ? baseFontPx + 1.5 : baseFontPx;
      ctx.font = `${cand.priority >= 2 || isOverviewZoom ? 600 : 500} ${fontSize}px "Source Sans 3", -apple-system, sans-serif`;
      const tw = ctx.measureText(text).width;
      const lx0 = sx - tw / 2 - padX;
      const lx1 = sx + tw / 2 + padX;
      const ly0 = sy + r + 4;
      const ly1 = ly0 + fontSize + padY;

      if (cand.priority < 3 && collides(lx0, ly0, lx1, ly1)) continue;
      placed.push({ x0: lx0, y0: ly0, x1: lx1, y1: ly1 });
      if (cand.priority === 1) generalPlaced++;

      if (cand.priority === 3) {
        // Quiet framed pill label for the active/hovered hotspot
        const padX = 7;
        const padY = 3;
        const rx = sx - tw / 2 - padX;
        const ry = ly0 - 1;
        const rw = tw + padX * 2;
        const rh = fontSize + padY * 2;
        ctx.fillStyle = pal.pillBg;
        ctx.strokeStyle = pal.pillBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(rx, ry, rw, rh, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = pal.labelInk;
        ctx.fillText(text, sx, ly0 + 1.5);
      } else {
        ctx.strokeStyle = pal.labelHalo;
        ctx.lineWidth = forExport ? 5.5 : 4.2;
        ctx.strokeText(text, sx, ly0);
        ctx.fillStyle = cand.priority === 2 ? pal.labelInk : pal.labelMuted;
        ctx.fillText(text, sx, ly0);
      }
    }
    ctx.restore();
  }
}
