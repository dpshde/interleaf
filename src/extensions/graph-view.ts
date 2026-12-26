/**
 * Interleaf Graph View — Optional extra UI view mounted on `/graph`.
 *
 * Visualizes:
 *   1. Cross-references (`xref`, `chain`, inline `[[REF]]`) & annotated passages via Mermaid `flowchart` + `pele`
 *   2. Version history (`SavedCommit[]`) via Mermaid `gitGraph` + `pele`
 *
 * Full support for Personal `.leaf` Workspace, all imported Spaces (`savedWorkspace.layers`),
 * Interleaf's Open `.leaf` Library (Brotli-11 on R2), local file imports, 40+ MB Rust-indexed
 * commentary slicing, and open-format exports (Mermaid / pele.run, JSON Canvas `.canvas`, Git `.bundle`).
 */

import { register, render } from "pele/core";
import flowchart from "pele/diagrams/flowchart";
import gitGraph from "pele/diagrams/gitGraph";
import { formatActorDisplay } from "../core/actor-display";
import {
  BOOK_BY_CODE,
  humanRefLabel,
  parseRef,
  readerHrefForRef,
  splitTextWithAtRefs,
  type Translation,
} from "../core/bible";
import { buildDiffHunks, styleLeafDiffLine, type DiffLine } from "../core/diff";
import { findPhraseSpan } from "../core/wasm-bridge";
import { sanitizeLayerFilename } from "../core/github-sync";
import { loadIdbVault } from "../core/idb-store";
import { importToLeaf } from "../core/importers";
import {
  bookDisplayName,
  fetchLibraryAtlas,
  fetchLibraryCatalog,
  fetchLibraryLeafSource,
  formatCompactLicense,
  formatLibraryBytes,
  formatLibraryCounts,
  formatLibraryQualityLabel,
  formatLibraryQualityTitle,
  FULL_PACK_BOOK_CODE,
  fullWorkOptionLabel,
  getCachedLibraryCatalog,
  groupLoadedSpaces,
  isLibraryPackStarred,
  LIBRARY_CATEGORIES,
  LIBRARY_GITHUB_REPO_URL,
  LIBRARY_GITHUB_REQUESTS_URL,
  LIBRARY_GITHUB_SUBMIT_URL,
  matchesLibraryPackQuery,
  orderedPackBookCodes,
  pickDefaultBookForPack,
  resolveLibraryUrl,
  resolvePackSelection,
  sortLibraryPacksWithStarred,
  SPACE_GROUP_PREVIEW_LIMIT,
  toggleStarredLibraryPack,
  type LibraryCatalog,
  type LibraryCategory,
  type LibraryPack,
} from "../core/leaf-library";
import {
  buildLeafAtlas,
  extractScopedLeafDocument,
  formatSpaceDeletePrompt,
  getLayerScopeIndex,
  parseDocument,
  summarizeSpaceDeletion,
  type LayerScopeIndex,
  type LeafAtlas,
  type MarkArtifact,
  type ParsedDocument,
} from "../core/parser";
import { PRESETS } from "../core/presets";
import { mergeDocuments, resolveCommitMessage } from "../core/workspace";
import { loadBookBsb, loadBookKjv, loadFullBsbCorpus, loadKjvTranslation } from "../demo-provider";
import {
  copyTextToClipboard,
  downloadBlobFile,
  exportGitBundleFile,
  loadSavedWorkspace,
  saveSeparateLeafLayerToIdb,
  saveWorkspacePatch,
  type SavedCommit,
  type SavedOverlayLayer,
  type SavedWorkspace,
} from "../storage";
import {
  AtlasCanvasController,
  prepareAtlasLayer,
  type AtlasGranularity,
  type AtlasLayoutMode,
  type AtlasPreparedLayer,
  type AtlasRenderNode,
} from "./graph-atlas";
import {
  buildGraphShareUrl,
  buildHistoryGraph,
  buildLayerHistoryGraph,
  buildXrefGraph,
  classifyBlame,
  DEFAULT_GRAPH_MAX_EDGES,
  DEFAULT_GRAPH_MAX_NODES,
  emitHistoryMermaid,
  emitXrefJsonCanvas,
  emitXrefMermaid,
  formatSourceActorLabel,
  formatSpaceSourceLabel,
  LARGE_GRAPH_SOURCE_BYTES,
  lookupPassageVerses,
  parseGraphShareUrl,
  pickDefaultXrefNodeId,
  refToNodeId,
  resolveLibraryPackForLayer,
  type EdgeKindFilter,
  type GraphDirection,
  type GraphShareTarget,
  type GraphViewMode,
  type HistoryCommitNode,
  type HistoryGraph,
  type HopScope,
  type ProvenanceFilter,
  type XrefGraph,
  type XrefGraphEdge,
  type XrefGraphNode,
} from "./graph-model";
import "./graph-view.css";

register(flowchart, gitGraph);

type ViewTab = "xrefs" | "history";
type SpacesSheetTab = "spaces" | "library";

const LAYER_SOURCE_PREFIX = "layer:";
const PACK_SOURCE_PREFIX = "pack:";
const LARGE_BOOK_AUTO_CHAPTER_BLOCKS = 160;
const EDGES_INITIAL_VISIBLE = 18;
const LINK_ICON_PATH = "M6.5 9.5l3-3M5 7.5L3.8 8.7a2.5 2.5 0 0 0 3.5 3.5L8.5 11M11 8.5l1.2-1.2a2.5 2.5 0 0 0-3.5-3.5L7.5 5";

interface EphemeralPackSource {
  readonly packId: string;
  readonly shard: string | null;
  readonly filename: string;
  readonly label: string;
  readonly source: string;
  readonly prebuiltAtlas?: LeafAtlas | null;
  readonly packMeta?: LibraryPack | null;
}

interface ViewState {
  tab: ViewTab;
  viewMode: GraphViewMode;
  atlasGranularity: AtlasGranularity;
  atlasGranularityExplicit: boolean;
  atlasLayout: AtlasLayoutMode;
  atlasSelectedId: string | null;
  atlasLazyShardLoading: string | null;
  savingFullPack: boolean;
  sourceId: string;
  overlayPersonal: boolean;
  theme: "paper" | "ink";
  translation: Translation;
  direction: GraphDirection;
  provenance: ProvenanceFilter;
  edgeKind: EdgeKindFilter;
  bookScope: string | null;
  chapterScope: string | null;
  userClearedBookChapter: boolean;
  chainName: string | null;
  query: string;
  hopScope: HopScope;
  selectedNodeId: string | null;
  budgetCenterNodeId: string | null;
  selectedCommitId: string | null;
  showMermaidDrawer: boolean;
  showFullSnapshot: boolean;
  commitDraft: string;
  savedWorkspace: Partial<SavedWorkspace> | null;
  // Spaces & Open .leaf Library picker state
  spacesOpen: boolean;
  spacesTab: SpacesSheetTab;
  spacesQuery: string;
  spacesExpandedGroups: Set<string>;
  pendingDeleteLayerId: string | null;
  libraryCatalog: LibraryCatalog | null;
  libraryLoading: boolean;
  libraryError: string | null;
  libraryCategory: "all" | LibraryCategory;
  librarySelectedBooks: Record<string, string>;
  libraryDownloadingId: string | null;
  // Context hints from URL / Reader & ephemeral shared library links
  preferredChapter: string | null;
  pendingLayerName: string | null;
  pendingPackId: string | null;
  pendingPackShard: string | null;
  pendingPackBook: string | null;
  ephemeralPack: EphemeralPackSource | null;
  sharedPackLoading: string | null;
  sharedPackError: string | null;
  copiedShareLink: boolean;
  // Inspector local disclosures
  inspectorOpen: boolean;
  versesExpanded: boolean | null;
  collapsedSections: Set<string>;
  expandedNoteIds: Set<string>;
  showAllNotesForNode: string | null;
  showAllEdgesKey: string | null;
  showAllOverviewHotspots: boolean;
  showAllOverviewChains: boolean;
}

interface ActiveSourceData {
  readonly sourceId: string;
  readonly kind: "workspace" | "layer" | "pack" | "preset";
  readonly label: string;
  readonly filename: string;
  readonly source: string;
  readonly personalSource: string;
  readonly layer: SavedOverlayLayer | null;
  readonly layers: readonly SavedOverlayLayer[];
  readonly commits: readonly SavedCommit[];
  readonly isWorkspace: boolean;
  readonly isLargeIndexed: boolean;
  readonly isEphemeralShared: boolean;
  readonly shareTarget: GraphShareTarget | null;
  readonly prebuiltAtlas: LeafAtlas | null;
  readonly packMeta: LibraryPack | null;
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

function svgIcon(pathD: string, size = 14, filled = false): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

function layerSourceId(layerName: string): string {
  return `${LAYER_SOURCE_PREFIX}${sanitizeLayerFilename(layerName)}`;
}

function findLayerBySourceId(
  layers: readonly SavedOverlayLayer[],
  sourceId: string,
): SavedOverlayLayer | null {
  if (!sourceId.startsWith(LAYER_SOURCE_PREFIX)) return null;
  const target = sanitizeLayerFilename(sourceId.slice(LAYER_SOURCE_PREFIX.length));
  return (
    layers.find((l) => l.id === sourceId || sanitizeLayerFilename(l.name) === target) ?? null
  );
}

function refBookCode(ref: string): string {
  const dot = ref.indexOf(".");
  return (dot > 0 ? ref.slice(0, dot) : ref).toUpperCase();
}

function pickInitialBookFromIndex(index: LayerScopeIndex, preferredBook: string | null): string | null {
  if (index.books.length === 0) return null;
  if (preferredBook && index.books.some((b) => b.code === preferredBook)) return preferredBook;
  for (const fallback of ["ROM", "JHN", "MAT", "GEN", "PSA", "PHM"]) {
    if (index.books.some((b) => b.code === fallback)) return fallback;
  }
  return index.books[0].code;
}

function appendTextWithAtRefs(
  parent: HTMLElement,
  text: string,
  onGraphRefClick?: (canonicalRef: string) => boolean,
  openLayerName?: string | null,
): void {
  const wikiRe = /\[\[([^\]]+)\]\]/g;
  let lastIdx = 0;

  const hrefFor = (canonical: string) => {
    const base = readerHrefForRef(canonical);
    return openLayerName ? `${base}&openLayer=${encodeURIComponent(openLayerName)}` : base;
  };

  const appendPlainWithAt = (chunk: string) => {
    for (const part of splitTextWithAtRefs(chunk)) {
      if (part.kind === "text") {
        parent.append(document.createTextNode(part.text));
      } else {
        const a = el("a", "gp-inline-ref", part.text);
        a.href = hrefFor(part.canonical);
        a.title = `Jump to ${humanRefLabel(part.canonical)}`;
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
      a.href = hrefFor(parsed.canonical);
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
  const spans: { start: number; end: number; mark: MarkArtifact }[] = [];
  for (const m of marks) {
    if (!m.quote) continue;
    const sp = findPhraseSpan(text, m.quote);
    if (!sp) continue;
    spans.push({ start: sp.start, end: sp.end, mark: m });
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
  openLayerName?: string | null,
): void {
  const lines = text.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  const allBullets = lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));
  if (allBullets) {
    const ul = el("ul", "gp-note-list");
    for (const line of lines) {
      const li = el("li");
      appendTextWithAtRefs(li, line.replace(/^\s*[-*•]\s+/, ""), onGraphRefClick, openLayerName);
      ul.append(li);
    }
    parent.append(ul);
    return;
  }
  for (const line of lines) {
    const p = el("p", "gp-note-para");
    appendTextWithAtRefs(p, line.trim(), onGraphRefClick, openLayerName);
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
  const parsedUrl = parseGraphShareUrl(window.location.search);
  const saved = loadSavedWorkspace();
  const matchedPreset = parsedUrl.presetId ? PRESETS.find((p) => p.id === parsedUrl.presetId) : null;
  const urlLayerNorm = parsedUrl.layerName ? sanitizeLayerFilename(parsedUrl.layerName) : null;
  const urlPackId = parsedUrl.packId;
  const parsedUrlRef = parsedUrl.ref ? parseRef(parsedUrl.ref) : null;

  const initialLayers = saved?.layers ?? [];
  const matchedUrlLayer = urlLayerNorm
    ? initialLayers.find((l) => sanitizeLayerFilename(l.name) === urlLayerNorm)
    : null;
  const activeSavedLayer =
    !matchedPreset && !urlLayerNorm && !urlPackId
      ? initialLayers.find((l) => l.enabled) ?? null
      : null;

  const initialSourceId = matchedPreset
    ? matchedPreset.id
    : urlPackId
      ? `${PACK_SOURCE_PREFIX}${urlPackId}`
      : matchedUrlLayer
        ? layerSourceId(matchedUrlLayer.name)
        : activeSavedLayer
          ? layerSourceId(activeSavedLayer.name)
          : saved?.source?.trim()
            ? "workspace"
            : PRESETS[0].id;

  const preferredChapter = parsedUrl.preferredChapter ?? saved?.currentChapter ?? null;

  const urlImpliesWholeWorkAtlas =
    Boolean(urlPackId) &&
    !parsedUrl.chapterScope &&
    !parsedUrl.chainName &&
    parsedUrl.hopScope === "all" &&
    (!parsedUrl.shard || parsedUrl.shard === FULL_PACK_BOOK_CODE) &&
    !parsedUrl.bookScope;
  const initialLayerSource = matchedUrlLayer?.source ?? activeSavedLayer?.source ?? "";
  const initialLayerIsFullMultiBook =
    !matchedPreset &&
    !urlPackId &&
    !parsedUrl.chapterScope &&
    !parsedUrl.chainName &&
    initialLayerSource.length > LARGE_GRAPH_SOURCE_BYTES;
  const initialViewMode: GraphViewMode =
    parsedUrl.viewMode ?? (urlImpliesWholeWorkAtlas || initialLayerIsFullMultiBook ? "atlas" : "diagram");

  const state: ViewState = {
    tab: parsedUrl.tab,
    viewMode: initialViewMode,
    atlasGranularity: parsedUrl.granularity ?? "chapters",
    atlasGranularityExplicit: parsedUrl.granularity !== null,
    atlasLayout: parsedUrl.atlasLayout,
    atlasSelectedId:
      initialViewMode === "atlas"
        ? (parsedUrlRef?.canonical ?? parsedUrl.ref ?? null)
        : null,
    atlasLazyShardLoading: null,
    savingFullPack: false,
    sourceId: initialSourceId,
    overlayPersonal: false,
    theme: saved?.theme === "ink" ? "ink" : "paper",
    translation: saved?.translation === "KJV" ? "KJV" : "BSB",
    direction: parsedUrl.direction,
    provenance: parsedUrl.provenance,
    edgeKind: parsedUrl.edgeKind,
    bookScope: parsedUrl.bookScope,
    chapterScope: parsedUrl.chapterScope,
    userClearedBookChapter: false,
    chainName: parsedUrl.chainName,
    query: parsedUrl.query,
    hopScope: parsedUrl.hopScope,
    selectedNodeId: parsedUrlRef
      ? refToNodeId(parsedUrlRef.canonical)
      : parsedUrl.ref
        ? refToNodeId(parsedUrl.ref)
        : null,
    budgetCenterNodeId: parsedUrlRef
      ? refToNodeId(parsedUrlRef.canonical)
      : parsedUrl.ref
        ? refToNodeId(parsedUrl.ref)
        : null,
    selectedCommitId: null,
    showMermaidDrawer: false,
    showFullSnapshot: false,
    commitDraft: "",
    savedWorkspace: saved,
    spacesOpen: false,
    spacesTab: "spaces",
    spacesQuery: "",
    spacesExpandedGroups: new Set<string>(),
    pendingDeleteLayerId: null,
    libraryCatalog: getCachedLibraryCatalog(),
    libraryLoading: false,
    libraryError: null,
    libraryCategory: "all",
    librarySelectedBooks: {},
    libraryDownloadingId: null,
    preferredChapter,
    pendingLayerName: urlLayerNorm && !matchedUrlLayer ? urlLayerNorm : null,
    pendingPackId: urlPackId,
    pendingPackShard: parsedUrl.shard,
    pendingPackBook: parsedUrl.bookScope,
    ephemeralPack: null,
    sharedPackLoading: urlPackId ? formatSourceActorLabel(urlPackId) : null,
    sharedPackError: null,
    copiedShareLink: false,
    inspectorOpen: true,
    versesExpanded: null,
    collapsedSections: new Set<string>(),
    expandedNoteIds: new Set<string>(),
    showAllNotesForNode: null,
    showAllEdgesKey: null,
    showAllOverviewHotspots: false,
    showAllOverviewChains: false,
  };

  // Memoization caches so clicking nodes/commits and switching scopes stay O(1) / sub-20ms
  let cachedScopeIndexSrc = "";
  let cachedScopeIndex: LayerScopeIndex | null = null;
  let cachedDocKey = "";
  let cachedDoc: ParsedDocument | null = null;
  let cachedXrefKey = "";
  let cachedXrefGraph: XrefGraph | null = null;
  let cachedHistKey = "";
  let cachedHistGraph: HistoryGraph | null = null;
  let cachedAtlasKey = "";
  let cachedAtlas: LeafAtlas | null = null;
  let cachedPreparedAtlasKey = "";
  let cachedPreparedAtlas: AtlasPreparedLayer | null = null;
  let lastGraphRenderKey = "";
  const requestedBooks = new Set<string>();
  const lazyPackSourceCache = new Map<string, string>();
  const lazyPackInflight = new Set<string>();

  // Pan & zoom canvas state
  let panX = 0;
  let panY = 0;
  let scale = 1;
  let naturalW = 0;
  let naturalH = 0;
  let userAdjustedView = false;
  let toastTimer: number | null = null;
  let toastEl: HTMLDivElement | null = null;
  let copiedShareTimer: number | null = null;
  let zoomReadoutEl: HTMLButtonElement | null = null;
  let dirBtnEl: HTMLButtonElement | null = null;
  let searchDebounceTimer: number | null = null;

  const shell = el("div", `gp-shell theme-${state.theme}`);
  const topbar = el("header", "gp-topbar");
  const main = el("main", "gp-main");
  const canvasCol = el("section", "gp-canvas-col");
  const toolbar = el("div", "gp-toolbar");
  const stageWrap = el("div", "gp-stage-wrap");
  const scopeNotice = el("div", "gp-scope-notice");
  scopeNotice.style.display = "none";
  const stageViewport = el("div", "gp-stage-viewport");
  const stageCanvas = el("div", "gp-stage-canvas");
  stageViewport.appendChild(stageCanvas);
  const atlasHost = el("div", "gp-atlas-host");
  const zoomControls = el("div", "gp-zoom-controls");
  const footerBar = el("div", "gp-footer-bar");
  const mermaidDrawer = el("div", "gp-mermaid-drawer");
  const inspector = el("aside", "gp-inspector");

  // Anchored Spaces & Open .leaf Library popover
  const spacesBackdrop = el("div", "gp-spaces-backdrop");
  spacesBackdrop.style.display = "none";
  const spacesPopover = el("div", "gp-spaces-sheet");
  spacesPopover.setAttribute("role", "dialog");
  spacesPopover.setAttribute("aria-label", "Spaces and Open Library");
  spacesPopover.style.display = "none";

  // Hidden file input for local `+ Import` right inside Graph View
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".leaf,.md,.markdown,.txt,.csv,.tsv,.json,.jsonl,.ndjson,.html,.htm";
  fileInput.style.display = "none";

  stageWrap.append(scopeNotice, stageViewport, atlasHost, zoomControls);
  canvasCol.append(toolbar, stageWrap, footerBar, mermaidDrawer);
  main.append(canvasCol, inspector);
  shell.append(topbar, main, spacesBackdrop, spacesPopover, fileInput);
  root.innerHTML = "";
  root.appendChild(shell);

  const patchWorkspace = (patch: Partial<SavedWorkspace>) => {
    state.savedWorkspace = saveWorkspacePatch(patch, PRESETS[0].source, PRESETS[0].chapter, state.savedWorkspace);
  };

  const resetScopeForNewSource = () => {
    state.bookScope = null;
    state.chapterScope = null;
    state.userClearedBookChapter = false;
    state.chainName = null;
    state.query = "";
    state.provenance = "all";
    state.edgeKind = "all";
    state.hopScope = "all";
    state.selectedNodeId = null;
    state.budgetCenterNodeId = null;
    state.selectedCommitId = null;
    state.atlasSelectedId = null;
    state.atlasGranularityExplicit = false;
    state.atlasLazyShardLoading = null;
    state.showFullSnapshot = false;
    state.expandedNoteIds.clear();
    state.showAllNotesForNode = null;
    state.showAllEdgesKey = null;
    state.sharedPackError = null;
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
    }, 2600);
  };

  const openLibraryAtlasPack = async (
    pack: LibraryPack,
    options: { readonly preserveFilters?: boolean } = {},
  ) => {
    const preserveFilters = options.preserveFilters ?? false;
    state.libraryDownloadingId = pack.id;
    state.libraryError = null;
    state.sharedPackError = null;
    if (state.spacesOpen) renderSpacesSheet();
    try {
      const graphPath = pack.graphPath ?? `graphs/${pack.id}.graph.json`;
      const atlas = await fetchLibraryAtlas(graphPath);
      const fullFilename = sanitizeLayerFilename(`${pack.id.replace(/_/g, "-")}.leaf`);
      state.ephemeralPack = {
        packId: pack.id,
        shard: null,
        filename: fullFilename,
        label: pack.shortTitle,
        source: "",
        prebuiltAtlas: atlas,
        packMeta: pack,
      };
      state.sourceId = `${PACK_SOURCE_PREFIX}${pack.id}`;
      state.viewMode = "atlas";
      state.sharedPackLoading = null;
      state.overlayPersonal = false;
      state.libraryDownloadingId = null;
      state.spacesOpen = false;
      if (!preserveFilters) {
        resetScopeForNewSource();
        showToast(`Opened ${pack.shortTitle} full Atlas`);
      }
      renderAll();
    } catch (err) {
      // Fallback gracefully to the full .leaf pack if pre-built graph is not reachable
      const sel = resolvePackSelection(pack, FULL_PACK_BOOK_CODE);
      if (sel) {
        await openLibraryPack(pack, sel, { persistToIdb: false, preserveFilters });
        return;
      }
      const msg = err instanceof Error ? err.message : `Could not load ${pack.shortTitle}.`;
      state.libraryDownloadingId = null;
      state.libraryError = msg;
      if (state.sharedPackLoading) {
        state.sharedPackLoading = null;
        state.sharedPackError = msg;
        renderAll();
      } else if (state.spacesOpen) {
        renderSpacesSheet();
      }
    }
  };

  const ensureAtlasNotesSource = (data: ActiveSourceData, bookCode: string): string | null => {
    if (data.source.trim().length > 0) return data.source;
    const pack = data.packMeta;
    if (!pack) return null;
    const shardEntry = pack.kind === "sharded" ? pack.books?.[bookCode] : null;
    const targetPath = shardEntry?.path ?? pack.path;
    if (!targetPath) return null;
    const cacheKey = `${pack.id}:${shardEntry ? bookCode : "ALL"}`;
    const cached = lazyPackSourceCache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (!lazyPackInflight.has(cacheKey)) {
      lazyPackInflight.add(cacheKey);
      state.atlasLazyShardLoading = bookCode;
      void fetchLibraryLeafSource(targetPath)
        .then((raw) => {
          lazyPackSourceCache.set(cacheKey, raw.endsWith("\n") ? raw : `${raw}\n`);
          lazyPackInflight.delete(cacheKey);
          if (state.atlasLazyShardLoading === bookCode) state.atlasLazyShardLoading = null;
          if (state.tab === "xrefs" && state.viewMode === "atlas") {
            renderInspectorAndFooter();
          }
        })
        .catch(() => {
          lazyPackInflight.delete(cacheKey);
          if (state.atlasLazyShardLoading === bookCode) state.atlasLazyShardLoading = null;
          if (state.tab === "xrefs" && state.viewMode === "atlas") {
            renderInspectorAndFooter();
          }
        });
    }
    return null;
  };

  const switchToDiagramFromAtlas = (opts: {
    readonly bookCode?: string | null;
    readonly chapterRef?: string | null;
    readonly ref?: string | null;
    readonly chainName?: string | null;
  } = {}) => {
    const data = getActiveSourceData();
    const targetBook = opts.bookCode ?? (opts.chapterRef ? refBookCode(opts.chapterRef) : null) ?? state.bookScope;
    const targetChapter = opts.chapterRef ?? null;
    const targetRef = opts.ref ?? null;
    const targetChain = opts.chainName ?? null;

    if (data.source.trim().length > 0) {
      state.viewMode = "diagram";
      state.bookScope = targetBook;
      state.chapterScope = targetChapter;
      state.userClearedBookChapter = !targetChapter;
      state.chainName = targetChain;
      state.hopScope = "all";
      state.selectedNodeId = targetRef ? refToNodeId(targetRef) : null;
      state.budgetCenterNodeId = state.selectedNodeId;
      renderAll();
      return;
    }

    // Ephemeral pre-built Atlas pack: load the needed book shard (or single full work) cleanly
    const pack = data.packMeta;
    if (!pack) {
      state.viewMode = "diagram";
      renderAll();
      return;
    }
    const chosenCode =
      pack.kind === "sharded"
        ? targetBook && pack.books?.[targetBook]
          ? targetBook
          : FULL_PACK_BOOK_CODE
        : FULL_PACK_BOOK_CODE;
    const sel = resolvePackSelection(pack, chosenCode);
    if (!sel) return;

    const cacheKey = `${pack.id}:${!sel.isFull && chosenCode !== FULL_PACK_BOOK_CODE ? chosenCode : "ALL"}`;
    const cachedSrc = lazyPackSourceCache.get(cacheKey);
    const applyLoaded = (raw: string) => {
      const normalized = raw.endsWith("\n") ? raw : `${raw}\n`;
      state.ephemeralPack = {
        packId: pack.id,
        shard: !sel.isFull && chosenCode !== FULL_PACK_BOOK_CODE ? chosenCode : null,
        filename: sanitizeLayerFilename(sel.filename),
        label: sel.label,
        source: normalized,
        prebuiltAtlas: data.prebuiltAtlas,
        packMeta: pack,
      };
      state.sharedPackLoading = null;
      state.viewMode = "diagram";
      state.bookScope = targetBook;
      state.chapterScope = targetChapter;
      state.userClearedBookChapter = !targetChapter;
      state.chainName = targetChain;
      state.hopScope = "all";
      state.selectedNodeId = targetRef ? refToNodeId(targetRef) : null;
      state.budgetCenterNodeId = state.selectedNodeId;
      renderAll();
    };

    if (cachedSrc) {
      applyLoaded(cachedSrc);
      return;
    }

    state.sharedPackLoading = sel.label;
    state.viewMode = "diagram";
    renderAll();
    void fetchLibraryLeafSource(sel.path)
      .then((raw) => {
        lazyPackSourceCache.set(cacheKey, raw.endsWith("\n") ? raw : `${raw}\n`);
        applyLoaded(raw);
      })
      .catch((err) => {
        state.sharedPackLoading = null;
        state.viewMode = "atlas";
        showToast(err instanceof Error ? err.message : `Could not load ${sel.label}`);
        renderAll();
      });
  };

  const resolvePendingSharedPack = (catalog: LibraryCatalog) => {
    if (!state.pendingPackId) return;
    const packId = state.pendingPackId;
    const reqShard = state.pendingPackShard;
    const reqBook = state.pendingPackBook;
    state.pendingPackId = null;
    state.pendingPackShard = null;
    state.pendingPackBook = null;
    const pack = catalog.packs.find(
      (p) => p.id === packId || p.id.replace(/_/g, "-") === packId.replace(/_/g, "-"),
    );
    if (!pack) {
      state.sharedPackLoading = null;
      state.sharedPackError = `Library pack “${packId}” was not found in the Open .leaf Library.`;
      state.sourceId = state.savedWorkspace?.source?.trim() ? "workspace" : PRESETS[0].id;
      renderAll();
      return;
    }

    // Prefer instant pre-built whole-work Atlas whenever opening a full work in Atlas mode
    const wantsWholeWorkAtlas =
      state.viewMode === "atlas" &&
      (!reqShard || reqShard === FULL_PACK_BOOK_CODE) &&
      !state.chapterScope &&
      !state.chainName;

    if (wantsWholeWorkAtlas) {
      const fullName = sanitizeLayerFilename(`${pack.id.replace(/_/g, "-")}.leaf`);
      const existingFull = (state.savedWorkspace?.layers ?? []).find(
        (l) => sanitizeLayerFilename(l.name) === fullName,
      );
      if (existingFull) {
        state.sharedPackLoading = null;
        state.sharedPackError = null;
        state.ephemeralPack = null;
        state.sourceId = layerSourceId(existingFull.name);
        state.viewMode = "atlas";
        renderAll();
        return;
      }
      state.sharedPackLoading = pack.shortTitle;
      renderAll();
      void openLibraryAtlasPack(pack, { preserveFilters: true });
      return;
    }

    const chosenShard =
      pack.kind === "sharded"
        ? reqShard === FULL_PACK_BOOK_CODE
          ? FULL_PACK_BOOK_CODE
          : reqShard && pack.books?.[reqShard]
            ? reqShard
            : reqBook && pack.books?.[reqBook]
              ? reqBook
              : pickDefaultBookForPack(pack, state.preferredChapter?.split(".")[0] ?? null)
        : null;
    const sel = resolvePackSelection(pack, chosenShard);
    if (sel) {
      const shardCode = !sel.isFull && chosenShard && chosenShard !== FULL_PACK_BOOK_CODE ? chosenShard : null;
      const existing = (state.savedWorkspace?.layers ?? []).find(
        (l) => sanitizeLayerFilename(l.name) === sanitizeLayerFilename(sel.filename),
      );
      if (existing) {
        state.sharedPackLoading = null;
        state.sharedPackError = null;
        state.ephemeralPack = null;
        state.sourceId = layerSourceId(existing.name);
        renderAll();
      } else {
        state.sharedPackLoading = sel.label;
        renderAll();
        void openLibraryPack(pack, sel, {
          persistToIdb: false,
          preserveFilters: true,
          shardBookCode: shardCode,
        });
      }
    } else {
      state.sharedPackLoading = null;
      state.sharedPackError = `Could not resolve ${pack.shortTitle}.`;
      renderAll();
    }
  };

  const ensureLibraryCatalogLoaded = (force = false) => {
    if (!force && state.libraryCatalog) {
      if (state.pendingPackId) resolvePendingSharedPack(state.libraryCatalog);
      return;
    }
    if (!force && state.libraryLoading) return;
    state.libraryLoading = true;
    state.libraryError = null;
    if (state.spacesOpen) renderSpacesSheet();
    void fetchLibraryCatalog(force)
      .then((catalog) => {
        state.libraryCatalog = catalog;
        state.libraryLoading = false;
        state.libraryError = null;
        renderTopbar();
        if (state.spacesOpen) refreshSpacesSheetPreservingFocus();
        if (state.pendingPackId) {
          resolvePendingSharedPack(catalog);
        } else {
          // Catalog metadata arrival unlocks canonical share URLs for already-mounted library spaces
          syncBrowserUrl(getActiveSourceData());
          renderFooterAndDrawer(getActiveSourceData());
        }
      })
      .catch((err) => {
        state.libraryLoading = false;
        const msg = err instanceof Error ? err.message : "Could not load Open .leaf Library.";
        state.libraryError = msg;
        if (state.sharedPackLoading) {
          state.sharedPackLoading = null;
          state.sharedPackError = msg;
          renderAll();
        } else if (state.spacesOpen) {
          refreshSpacesSheetPreservingFocus();
        }
      });
  };

  const openLibraryPack = async (
    pack: LibraryPack,
    sel: NonNullable<ReturnType<typeof resolvePackSelection>>,
    options: {
      readonly persistToIdb?: boolean;
      readonly preserveFilters?: boolean;
      readonly shardBookCode?: string | null;
    } = {},
  ) => {
    const persistToIdb = options.persistToIdb ?? true;
    const preserveFilters = options.preserveFilters ?? false;
    state.libraryDownloadingId = pack.id;
    state.libraryError = null;
    state.sharedPackError = null;
    if (state.spacesOpen) renderSpacesSheet();
    try {
      const raw = await fetchLibraryLeafSource(sel.path);
      const normalized = raw.endsWith("\n") ? raw : `${raw}\n`;
      if (persistToIdb) {
        const savedName = await saveSeparateLeafLayerToIdb(sel.filename, normalized, { solo: true });
        const prevLayers = state.savedWorkspace?.layers ?? [];
        const others = prevLayers
          .filter((l) => sanitizeLayerFilename(l.name) !== savedName)
          .map((l) => ({ ...l, enabled: false }));
        const nextLayers: SavedOverlayLayer[] = [
          { id: `layer:${savedName}`, name: savedName, source: normalized, enabled: true },
          ...others,
        ];
        state.savedWorkspace = {
          ...(state.savedWorkspace ?? {}),
          layers: nextLayers,
        };
        state.ephemeralPack = null;
        state.sourceId = layerSourceId(savedName);
      } else {
        const cleanName = sanitizeLayerFilename(sel.filename);
        state.ephemeralPack = {
          packId: pack.id,
          shard: options.shardBookCode ?? null,
          filename: cleanName,
          label: sel.label,
          source: normalized,
          packMeta: pack,
        };
        state.sourceId = `${PACK_SOURCE_PREFIX}${pack.id}`;
      }
      state.sharedPackLoading = null;
      state.overlayPersonal = false;
      state.libraryDownloadingId = null;
      state.spacesOpen = false;
      if (!preserveFilters) {
        resetScopeForNewSource();
        showToast(`Opened ${sel.label}`);
      }
      renderAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Could not load ${sel.label}.`;
      state.libraryDownloadingId = null;
      state.libraryError = msg;
      if (state.sharedPackLoading) {
        state.sharedPackLoading = null;
        state.sharedPackError = msg;
        renderAll();
      } else if (state.spacesOpen) {
        renderSpacesSheet();
      }
    }
  };

  const persistEphemeralPackToSpaces = async (silent = false): Promise<string | null> => {
    const ep = state.ephemeralPack;
    if (!ep) return null;
    let sourceToSave = ep.source;
    let filenameToSave = ep.filename;
    if (!sourceToSave.trim()) {
      const fullPath = ep.packMeta?.path;
      if (!fullPath) return null;
      state.savingFullPack = true;
      if (!silent) renderToolbar(getActiveSourceData());
      try {
        const raw = await fetchLibraryLeafSource(fullPath);
        sourceToSave = raw.endsWith("\n") ? raw : `${raw}\n`;
        filenameToSave = sanitizeLayerFilename(`${ep.packId.replace(/_/g, "-")}.leaf`);
      } catch (err) {
        state.savingFullPack = false;
        if (!silent) {
          showToast(err instanceof Error ? err.message : `Could not download full ${ep.label}`);
          renderToolbar(getActiveSourceData());
        }
        return null;
      }
      state.savingFullPack = false;
    }
    const savedName = await saveSeparateLeafLayerToIdb(filenameToSave, sourceToSave, { solo: true });
    const prevLayers = state.savedWorkspace?.layers ?? [];
    const others = prevLayers
      .filter((l) => sanitizeLayerFilename(l.name) !== savedName)
      .map((l) => ({ ...l, enabled: false }));
    const nextLayers: SavedOverlayLayer[] = [
      { id: `layer:${savedName}`, name: savedName, source: sourceToSave, enabled: true },
      ...others,
    ];
    state.savedWorkspace = {
      ...(state.savedWorkspace ?? {}),
      layers: nextLayers,
    };
    state.ephemeralPack = null;
    state.sourceId = layerSourceId(savedName);
    if (!silent) {
      showToast(`Saved full ${ep.label} to Spaces`);
      renderAll();
    }
    return savedName;
  };

  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    void file.text().then(async (content) => {
      if (!content.trim()) {
        showToast(`"${file.name}" is empty`);
        return;
      }
      try {
        const res = importToLeaf(content, { filename: file.name });
        const total = res.importedMarks + res.importedNotes + res.importedXrefs + res.importedReads;
        const hasLeafStruct =
          res.format === "leaf" && /^\s*(rule\b|chain\b|@[1-3]?[A-Z]{2,3}\.\d+)/m.test(res.source);
        if (total === 0 && !hasLeafStruct) {
          showToast(`No study artifacts detected in "${file.name}"`);
          return;
        }
        const baseName = file.name.endsWith(".leaf")
          ? file.name
          : `${file.name.replace(/\.[^.]+$/, "")}.leaf`;
        const savedName = await saveSeparateLeafLayerToIdb(baseName, res.source, { solo: true });
        const prevLayers = state.savedWorkspace?.layers ?? [];
        const others = prevLayers
          .filter((l) => sanitizeLayerFilename(l.name) !== savedName)
          .map((l) => ({ ...l, enabled: false }));
        const nextLayers: SavedOverlayLayer[] = [
          { id: `layer:${savedName}`, name: savedName, source: res.source, enabled: true },
          ...others,
        ];
        state.savedWorkspace = {
          ...(state.savedWorkspace ?? {}),
          layers: nextLayers,
        };
        state.sourceId = layerSourceId(savedName);
        state.ephemeralPack = null;
        state.overlayPersonal = false;
        state.spacesOpen = false;
        state.viewMode = res.source.length > 50_000 ? "atlas" : "diagram";
        resetScopeForNewSource();
        showToast(`Imported ${savedName} (${total || "valid"} artifacts)`);
        renderAll();
      } catch (err) {
        showToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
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

  const getActiveSourceData = (): ActiveSourceData => {
    const layers = state.savedWorkspace?.layers ?? [];
    const personalSource = state.savedWorkspace?.source ?? "";

    if (state.sourceId.startsWith(PACK_SOURCE_PREFIX)) {
      if (state.ephemeralPack) {
        const ep = state.ephemeralPack;
        return {
          sourceId: state.sourceId,
          kind: "pack",
          label: ep.label,
          filename: ep.filename,
          source: ep.source,
          personalSource,
          layer: null,
          layers,
          commits: [],
          isWorkspace: false,
          isLargeIndexed: ep.source.length > LARGE_GRAPH_SOURCE_BYTES,
          isEphemeralShared: true,
          shareTarget: { kind: "pack", packId: ep.packId, shard: ep.shard },
          prebuiltAtlas: ep.prebuiltAtlas ?? null,
          packMeta: ep.packMeta ?? null,
        };
      }
      if (state.sharedPackLoading || state.sharedPackError) {
        const packId = state.sourceId.slice(PACK_SOURCE_PREFIX.length);
        return {
          sourceId: state.sourceId,
          kind: "pack",
          label: state.sharedPackLoading ?? formatSourceActorLabel(packId, state.libraryCatalog),
          filename: `${packId}.leaf`,
          source: "",
          personalSource,
          layer: null,
          layers,
          commits: [],
          isWorkspace: false,
          isLargeIndexed: false,
          isEphemeralShared: true,
          shareTarget: null,
          prebuiltAtlas: null,
          packMeta: null,
        };
      }
    }

    if (state.sourceId.startsWith(LAYER_SOURCE_PREFIX)) {
      const layer = findLayerBySourceId(layers, state.sourceId);
      if (layer) {
        const matchedLib = resolveLibraryPackForLayer(layer.name, state.libraryCatalog);
        return {
          sourceId: state.sourceId,
          kind: "layer",
          label: formatSpaceSourceLabel(layer.name, state.libraryCatalog),
          filename: layer.name,
          source: layer.source,
          personalSource,
          layer,
          layers,
          commits: state.savedWorkspace?.commits ?? [],
          isWorkspace: false,
          isLargeIndexed: layer.source.length > LARGE_GRAPH_SOURCE_BYTES,
          isEphemeralShared: false,
          shareTarget: matchedLib
            ? { kind: "pack", packId: matchedLib.pack.id, shard: matchedLib.bookCode }
            : null,
          prebuiltAtlas: null,
          packMeta: matchedLib?.pack ?? null,
        };
      }
    }

    if (state.sourceId === "workspace" && personalSource.trim()) {
      return {
        sourceId: "workspace",
        kind: "workspace",
        label: "My notes",
        filename: "study.leaf",
        source: personalSource,
        personalSource,
        layer: null,
        layers,
        commits: state.savedWorkspace?.commits ?? [],
        isWorkspace: true,
        isLargeIndexed: personalSource.length > LARGE_GRAPH_SOURCE_BYTES,
        isEphemeralShared: false,
        shareTarget: null,
        prebuiltAtlas: null,
        packMeta: null,
      };
    }

    const preset = PRESETS.find((p) => p.id === state.sourceId) ?? PRESETS[0];
    return {
      sourceId: preset.id,
      kind: "preset",
      label: preset.label,
      filename: `${preset.id}.leaf`,
      source: preset.source,
      personalSource,
      layer: null,
      layers: [],
      commits: [],
      isWorkspace: false,
      isLargeIndexed: false,
      isEphemeralShared: false,
      shareTarget: { kind: "preset", presetId: preset.id },
      prebuiltAtlas: null,
      packMeta: null,
    };
  };

  const getAtlasForSource = (data: ActiveSourceData): LeafAtlas => {
    if (data.prebuiltAtlas) return data.prebuiltAtlas;
    const key = `${data.sourceId}|${data.source.length}`;
    if (cachedAtlas && cachedAtlasKey === key) return cachedAtlas;
    cachedAtlasKey = key;
    cachedAtlas = buildLeafAtlas(data.source, 900);
    return cachedAtlas;
  };

  const getEffectiveAtlasGranularity = (atlas: LeafAtlas): AtlasGranularity => {
    if (state.atlasGranularityExplicit) return state.atlasGranularity;
    if (atlas.chapters.nodes.length <= 14 && atlas.passages.nodes.length > 0) return "passages";
    return state.atlasGranularity;
  };

  const getPreparedAtlas = (data: ActiveSourceData): AtlasPreparedLayer => {
    const atlas = getAtlasForSource(data);
    const gran = getEffectiveAtlasGranularity(atlas);
    const key = `${data.sourceId}|${data.source.length}|${Boolean(data.prebuiltAtlas)}|${gran}|${state.atlasLayout}`;
    if (cachedPreparedAtlas && cachedPreparedAtlasKey === key) return cachedPreparedAtlas;
    cachedPreparedAtlasKey = key;
    cachedPreparedAtlas = prepareAtlasLayer(atlas, gran, state.atlasLayout);
    return cachedPreparedAtlas;
  };

  const buildCurrentShareUrl = (data: ActiveSourceData): string | null => {
    if (!data.shareTarget || state.sharedPackLoading) return null;
    const isAtlas = state.tab === "xrefs" && state.viewMode === "atlas";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    if (isAtlas) {
      const atlas = getAtlasForSource(data);
      const gran = getEffectiveAtlasGranularity(atlas);
      return buildGraphShareUrl(
        origin,
        {
          target: data.shareTarget,
          tab: state.tab,
          viewMode: "atlas",
          granularity: gran,
          atlasLayout: state.atlasLayout,
          bookScope: state.bookScope,
          ref: state.atlasSelectedId,
          query: state.query,
        },
        state.libraryCatalog,
      );
    }
    const g = state.tab === "xrefs" ? getXrefGraph(data) : null;
    const selectedRef =
      state.tab === "xrefs" && state.selectedNodeId
        ? (g?.nodeById.get(state.selectedNodeId)?.ref ?? null)
        : null;
    return buildGraphShareUrl(
      origin,
      {
        target: data.shareTarget,
        tab: state.tab,
        viewMode: "diagram",
        bookScope: state.bookScope,
        chapterScope: state.chapterScope,
        chainName: state.chainName,
        ref: selectedRef,
        hopScope: state.hopScope,
        provenance: state.provenance,
        edgeKind: state.edgeKind,
        query: state.query,
        direction: state.direction,
      },
      state.libraryCatalog,
    );
  };

  const syncBrowserUrl = (data: ActiveSourceData) => {
    if (typeof window === "undefined" || state.sharedPackLoading || state.pendingPackId) return;
    const shareUrl = buildCurrentShareUrl(data);
    let nextPath = state.tab === "history" ? "/graph?tab=history" : "/graph";
    if (shareUrl) {
      const origin = window.location.origin;
      nextPath = shareUrl.startsWith(origin) ? shareUrl.slice(origin.length) : shareUrl;
    }
    const curPath = `${window.location.pathname}${window.location.search}`;
    if (curPath !== nextPath) {
      try {
        window.history.replaceState(null, "", nextPath);
      } catch {
        // Ignore restricted history APIs
      }
    }
    if (data.shareTarget) {
      const isAtlas = state.tab === "xrefs" && state.viewMode === "atlas";
      const scopePart = isAtlas
        ? state.atlasSelectedId
          ? humanRefLabel(state.atlasSelectedId)
          : "Full Atlas"
        : state.chainName
          ? state.chainName
          : state.chapterScope
            ? humanRefLabel(state.chapterScope)
            : state.bookScope
              ? bookDisplayName(state.bookScope)
              : null;
      document.title = scopePart
        ? `${data.label} · ${scopePart} — Interleaf Graph`
        : `${data.label} — Interleaf Graph`;
    } else {
      document.title = "Interleaf | Graph View";
    }
  };

  const copyShareUrl = async (url: string, successMessage: string) => {
    const ok = await copyTextToClipboard(url);
    showToast(ok ? successMessage : "Clipboard unavailable");
    return ok;
  };

  const getScopeIndexForLargeSource = (source: string): LayerScopeIndex => {
    if (cachedScopeIndex && cachedScopeIndexSrc === source) return cachedScopeIndex;
    cachedScopeIndexSrc = source;
    cachedScopeIndex = getLayerScopeIndex(source);
    return cachedScopeIndex;
  };

  /** Ensures large >2.2 MB library layers always have a concrete book (and chapter when huge) before parsing. */
  const ensureLargeLayerScope = (data: ActiveSourceData): LayerScopeIndex | null => {
    if (!data.isLargeIndexed) return null;
    const idx = getScopeIndexForLargeSource(data.source);
    if (idx.books.length === 0) return idx;
    const preferredBook = state.preferredChapter ? refBookCode(state.preferredChapter) : null;
    if (!state.bookScope || !idx.books.some((b) => b.code === state.bookScope)) {
      state.bookScope = pickInitialBookFromIndex(idx, preferredBook);
      state.chapterScope = null;
    }
    const bookInfo = idx.books.find((b) => b.code === state.bookScope) ?? idx.books[0];
    if (
      bookInfo &&
      bookInfo.chapters.length > 1 &&
      !state.chapterScope &&
      !state.userClearedBookChapter &&
      bookInfo.blocks > LARGE_BOOK_AUTO_CHAPTER_BLOCKS
    ) {
      const prefChMatch =
        state.preferredChapter && refBookCode(state.preferredChapter) === bookInfo.code
          ? Number(state.preferredChapter.split(".")[1])
          : NaN;
      const chosenCh =
        Number.isFinite(prefChMatch) && bookInfo.chapters.includes(prefChMatch)
          ? prefChMatch
          : bookInfo.chapters[0];
      state.chapterScope = `${bookInfo.code}.${chosenCh}`;
    }
    return idx;
  };

  const getParsedDocForSource = (data: ActiveSourceData): ParsedDocument => {
    const scopeIdx = ensureLargeLayerScope(data);
    const useOverlay =
      (data.kind === "layer" || data.kind === "pack") &&
      state.overlayPersonal &&
      data.personalSource.trim().length > 0;

    let effectiveSource = data.source;
    let sliceTag = "full";
    if (data.isLargeIndexed && scopeIdx && state.bookScope) {
      if (state.chapterScope) {
        effectiveSource = extractScopedLeafDocument(data.source, "chapter", state.chapterScope, true);
        sliceTag = `ch:${state.chapterScope}`;
      } else {
        effectiveSource = extractScopedLeafDocument(data.source, "book", state.bookScope, true);
        sliceTag = `bk:${state.bookScope}`;
      }
    }

    const docKey = `${data.sourceId}|${data.source.length}|${sliceTag}|ov:${useOverlay ? data.personalSource.length : 0}`;
    if (cachedDoc && cachedDocKey === docKey) return cachedDoc;

    let parsed: ParsedDocument;
    if (useOverlay) {
      const personalSlice =
        data.isLargeIndexed && state.chapterScope
          ? extractScopedLeafDocument(data.personalSource, "chapter", state.chapterScope, true)
          : data.isLargeIndexed && state.bookScope
            ? extractScopedLeafDocument(data.personalSource, "book", state.bookScope, true)
            : data.personalSource;
      const files: { readonly name: string; readonly source: string }[] = [];
      if (personalSlice.trim()) files.push({ name: "study.leaf", source: personalSlice });
      if (effectiveSource.trim()) files.push({ name: data.filename, source: effectiveSource });
      parsed = files.length > 0 ? mergeDocuments(files) : parseDocument("");
    } else {
      parsed = parseDocument(effectiveSource);
    }

    cachedDocKey = docKey;
    cachedDoc = parsed;
    return parsed;
  };

  const getXrefGraph = (data: ActiveSourceData): XrefGraph => {
    const doc = getParsedDocForSource(data);
    // When viewing a Rust-sliced large layer, the slice is already scoped to book/chapter
    const effectiveBookScope = data.isLargeIndexed ? null : state.bookScope;
    const effectiveChapterScope = data.isLargeIndexed ? null : state.chapterScope;
    // If no explicit center node is chosen yet, gently prefer a node in the user's current Reader chapter
    let effectiveCenterId = state.budgetCenterNodeId;
    if (!effectiveCenterId && state.preferredChapter && !effectiveBookScope && !effectiveChapterScope && !state.query.trim()) {
      const prefPrefix = `${state.preferredChapter}.`;
      for (const art of doc.artifacts) {
        const ref = art.kind === "xref" ? art.from : art.ref;
        if (ref === state.preferredChapter || ref.startsWith(prefPrefix)) {
          effectiveCenterId = refToNodeId(ref);
          break;
        }
      }
    }
    const key = [
      cachedDocKey,
      state.provenance,
      state.edgeKind,
      effectiveBookScope ?? "",
      effectiveChapterScope ?? "",
      state.chainName ?? "",
      state.query.trim().toLowerCase(),
      state.hopScope,
      effectiveCenterId ?? "",
    ].join("|");
    if (cachedXrefGraph && cachedXrefKey === key) return cachedXrefGraph;

    const graph = buildXrefGraph(doc, {
      provenance: state.provenance,
      edgeKind: state.edgeKind,
      bookScope: effectiveBookScope,
      chapterScope: effectiveChapterScope,
      chainName: state.chainName,
      query: state.query,
      focusNodeId: effectiveCenterId,
      hopScope: state.hopScope,
      includeIsolated: true,
      maxNodes: DEFAULT_GRAPH_MAX_NODES,
      maxEdges: DEFAULT_GRAPH_MAX_EDGES,
    });
    cachedXrefKey = key;
    cachedXrefGraph = graph;
    return graph;
  };

  const getHistoryGraph = (data: ActiveSourceData): HistoryGraph => {
    const key = `${data.sourceId}|${data.source.length}|${data.commits.map((c) => c.id).join(",")}|${data.layers.length}`;
    if (cachedHistGraph && cachedHistKey === key) return cachedHistGraph;
    const g =
      data.kind === "layer" && data.layer
        ? buildLayerHistoryGraph(data.commits, data.layer.id, data.layer.name, data.source)
        : buildHistoryGraph(data.commits, data.source, data.layers);
    cachedHistKey = key;
    cachedHistGraph = g;
    return g;
  };

  const getMermaidSource = (data: ActiveSourceData): string => {
    if (state.tab === "xrefs") {
      return emitXrefMermaid(getXrefGraph(data), {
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

  const ensureValidSelection = (data: ActiveSourceData) => {
    if (state.sharedPackLoading || state.pendingPackId) return;
    if (state.tab === "xrefs") {
      if (state.viewMode === "atlas") {
        const prepared = getPreparedAtlas(data);
        if (state.atlasSelectedId && !prepared.nodeById.has(state.atlasSelectedId)) {
          // If URL passed a passage/chapter while viewing books/chapters, gracefully map to its chapter or book!
          const parsed = parseRef(state.atlasSelectedId);
          if (parsed) {
            const chId = parsed.chapter !== null ? `${parsed.book}.${parsed.chapter}` : parsed.book;
            if (prepared.nodeById.has(chId)) state.atlasSelectedId = chId;
            else if (prepared.nodeById.has(parsed.book)) state.atlasSelectedId = parsed.book;
            else state.atlasSelectedId = null;
          } else {
            state.atlasSelectedId = null;
          }
        }
        return;
      }
      const g = getXrefGraph(data);
      if (!state.selectedNodeId || !g.nodeById.has(state.selectedNodeId)) {
        // Prefer a node in the user's current Reader chapter when available
        let prefMatch: string | null = null;
        if (state.preferredChapter) {
          for (const n of g.nodes) {
            if (n.chapterRef === state.preferredChapter) {
              prefMatch = n.nodeId;
              break;
            }
          }
        }
        state.selectedNodeId = prefMatch ?? pickDefaultXrefNodeId(g, state.translation);
      }
    } else {
      const h = getHistoryGraph(data);
      if (!state.selectedCommitId || !h.commitById.has(state.selectedCommitId)) {
        state.selectedCommitId = h.commits[h.commits.length - 1]?.commitId ?? null;
      }
    }
  };

  const ensureScriptureBookLoaded = (bookCode: string) => {
    const key = `${state.translation}:${bookCode}`;
    if (requestedBooks.has(key)) return;
    requestedBooks.add(key);
    const loader = state.translation === "KJV" ? loadBookKjv(bookCode) : loadBookBsb(bookCode);
    void loader.then((loaded) => {
      if (loaded && state.tab === "xrefs") renderInspectorAndFooter();
    });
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
      state.showAllNotesForNode = null;
      state.showAllEdgesKey = null;
      if (!state.inspectorOpen) {
        state.inspectorOpen = true;
        main.classList.remove("is-inspector-hidden");
        renderTopbar();
      }
      if (state.hopScope !== "all") {
        state.budgetCenterNodeId = id;
        renderAll();
      } else {
        syncSelectionClassesInSvg();
        renderInspectorAndFooter();
      }
    } else if (state.tab === "history" && id !== state.selectedCommitId) {
      state.selectedCommitId = id;
      state.showFullSnapshot = false;
      if (!state.inspectorOpen) {
        state.inspectorOpen = true;
        main.classList.remove("is-inspector-hidden");
        renderTopbar();
      }
      syncSelectionClassesInSvg();
      renderInspectorAndFooter();
    }
  });

  spacesBackdrop.onclick = () => {
    state.spacesOpen = false;
    renderSpacesSheet();
    renderTopbar();
  };

  const isAtlasActive = () => state.tab === "xrefs" && state.viewMode === "atlas";

  const atlasController = new AtlasCanvasController(atlasHost, {
    onSelectNode: (node) => {
      state.atlasSelectedId = node ? node.id : null;
      state.showAllNotesForNode = null;
      state.showAllEdgesKey = null;
      if (node && !state.inspectorOpen) {
        state.inspectorOpen = true;
        main.classList.remove("is-inspector-hidden");
        renderTopbar();
      }
      renderInspectorAndFooter();
    },
    onDrillDown: (node) => {
      switchToDiagramFromAtlas({
        bookCode: node.book,
        chapterRef: node.chapterRef,
        ref: node.topChild ?? (node.id.includes(".") ? node.id : null),
      });
    },
    onZoomChange: (pct) => {
      if (isAtlasActive() && zoomReadoutEl) {
        zoomReadoutEl.textContent = `${pct}%`;
      }
    },
  });
  atlasController.setTheme(state.theme);

  // Zoom + orientation/layout controls (quiet bottom-right floating pill shared by Atlas & Diagram)
  zoomReadoutEl = btn(
    "gp-zoom-btn",
    "100%",
    () => {
      if (isAtlasActive()) atlasController.fit();
      else fitCanvas();
    },
    "Fit & center graph",
  );
  dirBtnEl = btn(
    "gp-zoom-btn",
    state.direction,
    () => {
      if (isAtlasActive()) {
        state.atlasLayout = state.atlasLayout === "constellation" ? "ring" : "constellation";
        renderAll();
      } else {
        state.direction = state.direction === "LR" ? "TB" : "LR";
        if (dirBtnEl) dirBtnEl.textContent = state.direction;
        renderAll();
      }
    },
    "Switch layout",
  );
  zoomControls.append(
    btn(
      "gp-zoom-btn",
      "−",
      () => {
        if (isAtlasActive()) atlasController.zoomAt(0.78);
        else zoomAt(0.8);
      },
      "Zoom out",
    ),
    zoomReadoutEl,
    btn(
      "gp-zoom-btn",
      "+",
      () => {
        if (isAtlasActive()) atlasController.zoomAt(1.28);
        else zoomAt(1.25);
      },
      "Zoom in",
    ),
    el("span", "gp-divider"),
    dirBtnEl,
  );

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (!userAdjustedView && naturalW > 0) fitCanvas();
    }).observe(stageViewport);
  }

  let refreshSpacesBodyFn: (() => void) | null = null;
  const refreshSpacesSheetPreservingFocus = () => {
    if (!state.spacesOpen) return;
    if (refreshSpacesBodyFn) {
      refreshSpacesBodyFn();
    } else {
      renderSpacesSheet();
    }
  };

  const renderSpacesSheet = () => {
    if (!state.spacesOpen) {
      spacesBackdrop.style.display = "none";
      spacesPopover.style.display = "none";
      refreshSpacesBodyFn = null;
      return;
    }
    spacesBackdrop.style.display = "block";
    spacesPopover.style.display = "flex";
    spacesPopover.innerHTML = "";

    const layers = state.savedWorkspace?.layers ?? [];
    const layersByName = new Map(layers.map((l) => [sanitizeLayerFilename(l.name), l]));
    const activeData = getActiveSourceData();
    const currentBook =
      state.bookScope ??
      (state.preferredChapter ? refBookCode(state.preferredChapter) : null) ??
      "ROM";

    // Sheet header: Spaces | Library + Import + Close
    const head = el("div", "gp-spaces-head");
    const seg = el("div", "gp-segmented gp-segmented-sm");
    seg.setAttribute("role", "tablist");
    const mkTab = (id: SpacesSheetTab, label: string) => {
      const b = btn(
        `gp-seg-btn${state.spacesTab === id ? " is-active" : ""}`,
        label,
        () => {
          state.spacesTab = id;
          if (id === "library") ensureLibraryCatalogLoaded();
          renderSpacesSheet();
        },
      );
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", state.spacesTab === id ? "true" : "false");
      return b;
    };
    seg.append(mkTab("spaces", "Spaces"), mkTab("library", "Library"));

    const headActions = el("div", "gp-spaces-head-actions");
    const importBtn = el("button", "gp-icon-btn");
    importBtn.type = "button";
    importBtn.setAttribute("aria-label", "Import study file");
    importBtn.title = "Import a .leaf, Markdown, HTML, CSV, JSON, Logos, or YouVersion file";
    importBtn.append(svgIcon("M8 2.5v7.5M5 5.5L8 2.5l3 3M2.5 11v2.5h11V11", 13));
    importBtn.onclick = () => fileInput.click();

    const closeBtn = el("button", "gp-icon-btn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close spaces");
    closeBtn.append(svgIcon("M4 4l8 8M12 4l-8 8", 13));
    closeBtn.onclick = () => {
      state.spacesOpen = false;
      renderSpacesSheet();
      renderTopbar();
    };
    headActions.append(importBtn, closeBtn);
    head.append(seg, headActions);
    spacesPopover.append(head);

    // Unified search bar
    const searchWrap = el("div", "gp-spaces-search-wrap");
    const searchIco = el("span", "gp-spaces-search-ico");
    searchIco.setAttribute("aria-hidden", "true");
    searchIco.append(svgIcon("M7 12a5 5 0 1 0 0-10a5 5 0 0 0 0 10M14 14l-3.2-3.2", 13));
    const searchInput = el("input", "gp-spaces-search-input");
    searchInput.type = "search";
    searchInput.placeholder = "Search spaces & open library…";
    searchInput.setAttribute("aria-label", "Search spaces and open library");
    searchInput.value = state.spacesQuery;
    searchInput.oninput = () => {
      state.spacesQuery = searchInput.value;
      if (state.spacesQuery.trim() && !state.libraryCatalog && !state.libraryLoading) {
        ensureLibraryCatalogLoaded();
      }
      renderSpacesSheetBody();
    };
    searchWrap.append(searchIco, searchInput);
    spacesPopover.append(searchWrap);

    if (state.libraryError) {
      spacesPopover.append(el("div", "gp-spaces-error", state.libraryError));
    }

    const bodyHost = el("div", "gp-spaces-body-host");
    spacesPopover.append(bodyHost);

    const renderPackRow = (pack: LibraryPack): HTMLElement | null => {
      const chosenBook =
        pack.kind === "sharded"
          ? (state.librarySelectedBooks[pack.id] ?? pickDefaultBookForPack(pack, currentBook))
          : null;
      const sel = resolvePackSelection(pack, chosenBook);
      if (!sel) return null;
      const bookCodes = pack.kind === "sharded" ? orderedPackBookCodes(pack) : [];
      const isBusy = state.libraryDownloadingId === pack.id;
      const existing = layersByName.get(sanitizeLayerFilename(sel.filename));
      const isViewing =
        Boolean(existing && activeData.layer?.id === existing.id) ||
        Boolean(sel.isFull && state.ephemeralPack?.packId === pack.id && !state.ephemeralPack.shard);
      const counts = formatLibraryCounts(sel.notes, sel.xrefs, sel.chains, sel.rules);
      const wireSize = formatLibraryBytes(sel.brBytes);

      const row = el("div", "gp-lib-row");
      const top = el("div", "gp-lib-top");
      const nameWrap = el("span", "gp-lib-title-wrap");
      nameWrap.append(el("span", "gp-lib-name", pack.shortTitle));
      const qLabel = formatLibraryQualityLabel(pack.quality);
      if (qLabel && pack.quality) {
        const badge = el("span", `gp-lib-quality is-${pack.quality}`, qLabel);
        badge.title = formatLibraryQualityTitle(pack.quality, pack.qualityNote);
        badge.setAttribute("aria-label", `Data quality: ${qLabel}`);
        nameWrap.append(badge);
      }
      top.append(
        nameWrap,
        el("span", "gp-lib-license", formatCompactLicense(pack.license)),
      );
      const desc = el("div", "gp-lib-desc", pack.description);
      const qNoteEl =
        pack.quality && pack.quality !== "clean" && pack.qualityNote?.trim()
          ? el(
              "div",
              `gp-lib-quality-note${pack.quality === "raw-ocr" ? " is-raw-ocr" : ""}`,
              pack.qualityNote.trim(),
            )
          : null;
      const atlasHint =
        sel.isFull && pack.graphBrBytes
          ? ` · ${formatLibraryBytes(pack.graphBrBytes)} Atlas`
          : "";
      const meta = el("div", "gp-lib-meta", `${counts} · ${wireSize} br${atlasHint}`);

      const foot = el("div", "gp-lib-foot");
      if (pack.kind === "sharded" && bookCodes.length > 0) {
        const selEl = el("select", "gp-select gp-lib-book-select");
        selEl.setAttribute("aria-label", `Book scope for ${pack.shortTitle}`);
        if (pack.path) {
          const allOpt = el("option", undefined, fullWorkOptionLabel(pack));
          allOpt.value = FULL_PACK_BOOK_CODE;
          allOpt.selected = chosenBook === FULL_PACK_BOOK_CODE;
          selEl.append(allOpt);
        }
        for (const code of bookCodes) {
          const opt = el("option", undefined, bookDisplayName(code));
          opt.value = code;
          opt.selected = chosenBook === code;
          selEl.append(opt);
        }
        selEl.onchange = () => {
          state.librarySelectedBooks[pack.id] = selEl.value;
          renderSpacesSheetBody();
        };
        foot.append(selEl);
      } else {
        foot.append(el("span", "gp-lib-scope", "Full work"));
      }

      const actions = el("div", "gp-lib-actions");
      const starredIds = state.savedWorkspace?.starredLibraryPacks ?? [];
      const isStarred = isLibraryPackStarred(starredIds, pack.id);
      const starBtn = el("button", `gp-pill-btn gp-lib-dl-btn gp-lib-star-btn${isStarred ? " is-starred" : ""}`);
      starBtn.type = "button";
      starBtn.setAttribute("aria-pressed", isStarred ? "true" : "false");
      starBtn.setAttribute("aria-label", isStarred ? `Unstar ${pack.shortTitle}` : `Star ${pack.shortTitle}`);
      starBtn.title = isStarred ? `Remove ${pack.shortTitle} from starred` : `Pin ${pack.shortTitle} to top of Library`;
      starBtn.append(
        svgIcon("M8 2.2l1.75 3.55 3.92.57-2.83 2.76.67 3.9L8 11.14 4.49 12.98l.67-3.9L2.33 6.32l3.92-.57L8 2.2z", 12, isStarred),
      );
      starBtn.onclick = () => {
        const nextStarred = toggleStarredLibraryPack(state.savedWorkspace?.starredLibraryPacks ?? [], pack.id);
        patchWorkspace({ starredLibraryPacks: nextStarred });
        renderSpacesSheetBody();
      };

      const shareBtn = el("button", "gp-pill-btn gp-lib-dl-btn");
      shareBtn.type = "button";
      shareBtn.setAttribute("aria-label", `Copy shareable link for ${sel.label}`);
      shareBtn.title = `Copy shareable graph link for ${sel.label}`;
      shareBtn.append(svgIcon(LINK_ICON_PATH, 12));
      shareBtn.onclick = () => {
        const shardParam =
          pack.kind === "sharded"
            ? chosenBook === FULL_PACK_BOOK_CODE
              ? FULL_PACK_BOOK_CODE
              : chosenBook
            : null;
        const shareUrl = buildGraphShareUrl(
          window.location.origin,
          {
            target: { kind: "pack", packId: pack.id, shard: shardParam },
            viewMode: sel.isFull ? "atlas" : "diagram",
            bookScope: shardParam && shardParam !== FULL_PACK_BOOK_CODE ? shardParam : null,
          },
          state.libraryCatalog,
        );
        void copyShareUrl(shareUrl, `Copied link to ${sel.label}`);
      };

      const dl = el("a", "gp-pill-btn gp-lib-dl-btn");
      dl.href = resolveLibraryUrl(sel.path, true);
      dl.download = sel.filename;
      dl.setAttribute("aria-label", `Download ${sel.filename}`);
      dl.title = `Download ${sel.filename} (${wireSize} br → ${formatLibraryBytes(sel.rawBytes)} plain .leaf)`;
      dl.append(svgIcon("M8 2v8M5 7l3 3 3-3M3 13h10", 12));

      const openBtn = btn(
        `gp-pill-btn${!isViewing ? " is-active" : ""}`,
        isBusy ? "Loading…" : isViewing ? "Viewing" : "Open",
        () => {
          if (existing) {
            state.ephemeralPack = null;
            state.sourceId = layerSourceId(existing.name);
            state.overlayPersonal = false;
            state.spacesOpen = false;
            state.viewMode = sel.isFull ? "atlas" : "diagram";
            resetScopeForNewSource();
            renderAll();
          } else if (sel.isFull && pack.graphPath) {
            void openLibraryAtlasPack(pack, { preserveFilters: false });
          } else {
            state.viewMode = sel.isFull ? "atlas" : "diagram";
            void openLibraryPack(pack, sel, { persistToIdb: true, preserveFilters: false });
          }
        },
        sel.isFull ? `Open full ${pack.shortTitle} Atlas` : `Graph ${sel.label}`,
      );
      openBtn.disabled = isBusy;
      actions.append(starBtn, shareBtn, dl, openBtn);
      foot.append(actions);
      row.append(top, desc);
      if (qNoteEl) row.append(qNoteEl);
      row.append(meta, foot);
      return row;
    };

    const removeLayer = (id: string, title: string) => {
      state.pendingDeleteLayerId = null;
      const nextLayers = layers.filter((l) => l.id !== id);
      patchWorkspace({ layers: nextLayers });
      if (state.sourceId === id || activeData.layer?.id === id) {
        state.sourceId = state.savedWorkspace?.source?.trim() ? "workspace" : PRESETS[0].id;
        state.overlayPersonal = false;
        resetScopeForNewSource();
      }
      showToast(`Removed ${title}`);
      renderAll();
    };

    const renderSpacesSheetBody = () => {
      bodyHost.innerHTML = "";
      const q = state.spacesQuery.trim().toLowerCase();
      const catalog = state.libraryCatalog;

      if (state.spacesTab === "spaces") {
        const body = el("div", "gp-spaces-body");

        // Pinned personal workspace
        const hasPersonal = Boolean(state.savedWorkspace?.source?.trim());
        const showMyNotes =
          hasPersonal &&
          (!q || "my notes personal study.leaf workspace local".includes(q));
        if (showMyNotes) {
          const pinned = el("div", "gp-spaces-pinned");
          const isActive = activeData.kind === "workspace";
          const row = el("div", `gp-space-row${isActive ? " is-active" : ""}`);
          const mainBtn = el("button", "gp-space-row-main");
          mainBtn.type = "button";
          const chk = el("span", `gp-space-check${isActive ? " is-on" : ""}`);
          if (isActive) chk.append(svgIcon("M3 8.5l3 3 7-7", 11));
          mainBtn.append(
            chk,
            el("span", "gp-space-label", "My notes"),
            el("span", "gp-space-meta", "study.leaf"),
          );
          mainBtn.onclick = () => {
            state.ephemeralPack = null;
            state.sourceId = "workspace";
            state.overlayPersonal = false;
            state.spacesOpen = false;
            resetScopeForNewSource();
            renderAll();
          };
          const dlPrimaryBtn = el("button", "gp-space-action");
          dlPrimaryBtn.type = "button";
          dlPrimaryBtn.setAttribute("aria-label", "Download study.leaf");
          dlPrimaryBtn.title = "Download study.leaf";
          dlPrimaryBtn.append(svgIcon("M8 2v8M5 7l3 3 3-3M3 13h10", 12));
          dlPrimaryBtn.onclick = () => {
            const src = state.savedWorkspace?.source ?? "";
            if (src) downloadBlobFile("interleaf-study.leaf", src, "text/plain;charset=utf-8");
          };
          row.append(mainBtn, dlPrimaryBtn);
          pinned.append(row);
          body.append(pinned);
        }

        // Auto-grouped imported spaces (identical model to Reader Spaces sheet)
        const groupedSpaces = groupLoadedSpaces(
          layers.map((l) => ({
            ...l,
            enabled: activeData.layer?.id === l.id,
          })),
          catalog,
          state.spacesQuery,
          state.spacesExpandedGroups,
        );

        for (const group of groupedSpaces) {
          const grpEl = el("div", "gp-spaces-group");
          const gHead = el("div", "gp-spaces-group-head");
          gHead.append(
            el("span", "gp-spaces-group-label", group.label),
            el("span", "gp-spaces-group-count", String(group.totalWorks)),
          );
          const list = el("div", "gp-spaces-group-list");

          for (const work of group.works) {
            if (work.entries.length === 1) {
              const entry = work.entries[0];
              const isActive = activeData.layer?.id === entry.id;
              const row = el("div", `gp-space-row${isActive ? " is-active" : ""}`);
              const mainBtn = el("button", "gp-space-row-main");
              mainBtn.type = "button";
              mainBtn.title = `Graph ${work.title} (${entry.name})`;
              const chk = el("span", `gp-space-check${isActive ? " is-on" : ""}`);
              if (isActive) chk.append(svgIcon("M3 8.5l3 3 7-7", 11));
              mainBtn.append(chk, el("span", "gp-space-label", work.title));
              if (entry.scopeLabel) {
                mainBtn.append(el("span", "gp-space-scope", entry.scopeLabel));
              }
              mainBtn.onclick = () => {
                state.ephemeralPack = null;
                state.sourceId = layerSourceId(entry.name);
                state.overlayPersonal = false;
                state.spacesOpen = false;
                state.viewMode = entry.isFull && entry.sourceBytes > 50_000 ? "atlas" : "diagram";
                resetScopeForNewSource();
                renderAll();
              };
              const dlRowBtn = el("button", "gp-space-action");
              dlRowBtn.type = "button";
              dlRowBtn.setAttribute("aria-label", `Download ${entry.name}`);
              dlRowBtn.title = `Download ${entry.name}`;
              dlRowBtn.append(svgIcon("M8 2v8M5 7l3 3 3-3M3 13h10", 12));
              dlRowBtn.onclick = () => {
                const layerSrc = layers.find((l) => l.id === entry.id)?.source ?? "";
                if (layerSrc) downloadBlobFile(entry.name, layerSrc, "text/plain;charset=utf-8");
              };
              const matchedPack = resolveLibraryPackForLayer(entry.name, catalog);
              if (matchedPack) {
                const shareRowBtn = el("button", "gp-space-remove");
                shareRowBtn.type = "button";
                shareRowBtn.setAttribute("aria-label", `Copy link to ${work.title}`);
                shareRowBtn.title = `Copy shareable graph link for ${work.title}`;
                shareRowBtn.append(svgIcon(LINK_ICON_PATH, 11));
                shareRowBtn.onclick = () => {
                  const shareUrl = buildGraphShareUrl(
                    window.location.origin,
                    {
                      target: {
                        kind: "pack",
                        packId: matchedPack.pack.id,
                        shard: matchedPack.bookCode,
                      },
                      viewMode: matchedPack.isFull ? "atlas" : "diagram",
                      bookScope: matchedPack.bookCode,
                    },
                    catalog,
                  );
                  void copyShareUrl(shareUrl, `Copied link to ${work.title}`);
                };
                row.append(mainBtn, shareRowBtn, dlRowBtn);
              } else {
                row.append(mainBtn, dlRowBtn);
              }
              const rmBtn = el("button", "gp-space-remove");
              rmBtn.type = "button";
              rmBtn.setAttribute("aria-label", entry.editable ? `Delete ${work.title}` : `Remove ${work.title}`);
              rmBtn.title = entry.editable ? `Delete ${work.title}` : `Remove ${work.title}`;
              rmBtn.append(svgIcon("M4 4l8 8M12 4l-8 8", 11));
              rmBtn.onclick = () => {
                if (entry.editable) {
                  state.pendingDeleteLayerId = entry.id;
                  renderSpacesSheetBody();
                } else {
                  removeLayer(entry.id, work.title);
                }
              };
              row.append(rmBtn);
              list.append(row);
              if (entry.editable && state.pendingDeleteLayerId === entry.id) {
                const layerSource = layers.find((l) => l.id === entry.id)?.source ?? "";
                const summary = summarizeSpaceDeletion(layerSource);
                const confirmBox = el("div", "gp-space-delete-confirm");
                confirmBox.setAttribute("role", "alertdialog");
                confirmBox.append(
                  el("p", "gp-space-delete-msg", formatSpaceDeletePrompt(work.title, summary)),
                );
                const actions = el("div", "gp-space-delete-actions");
                actions.append(
                  btn("gp-space-delete-cancel", "Cancel", () => {
                    state.pendingDeleteLayerId = null;
                    renderSpacesSheetBody();
                  }),
                  btn("gp-space-delete-go", "Delete", () => removeLayer(entry.id, work.title)),
                );
                confirmBox.append(actions);
                list.append(confirmBox);
              }
            } else {
              // Multi-shard work collapsed into one work card with compact book chips
              const card = el("div", `gp-space-work-card${work.hasActive ? " is-active" : ""}`);
              const wHead = el("div", "gp-space-work-head");
              wHead.append(
                el("span", "gp-space-work-title", work.title),
                el("span", "gp-space-work-count", `${work.entries.length} scopes`),
              );
              const rail = el("div", "gp-space-shard-rail");
              for (const entry of work.entries) {
                const isActive = activeData.layer?.id === entry.id;
                const chipLabel = entry.scopeLabel ?? formatSpaceSourceLabel(entry.name, catalog);
                const chip = el("div", `gp-space-shard-chip${isActive ? " is-active" : ""}`);
                const openChip = el("button", "gp-space-shard-open");
                openChip.type = "button";
                openChip.title = `Graph ${work.title} — ${chipLabel}`;
                if (isActive) openChip.append(svgIcon("M3 8.5l3 3 7-7", 10));
                openChip.append(el("span", undefined, chipLabel));
                openChip.onclick = () => {
                  state.ephemeralPack = null;
                  state.sourceId = layerSourceId(entry.name);
                  state.overlayPersonal = false;
                  state.spacesOpen = false;
                  resetScopeForNewSource();
                  renderAll();
                };
                const dlChip = el("button", "gp-space-shard-export");
                dlChip.type = "button";
                dlChip.setAttribute("aria-label", `Download ${entry.name}`);
                dlChip.title = `Download ${entry.name}`;
                dlChip.append(svgIcon("M8 2v8M5 7l3 3 3-3M3 13h10", 10));
                dlChip.onclick = () => {
                  const layerSrc = layers.find((l) => l.id === entry.id)?.source ?? "";
                  if (layerSrc) downloadBlobFile(entry.name, layerSrc, "text/plain;charset=utf-8");
                };
                const rmChip = el("button", "gp-space-shard-remove");
                rmChip.type = "button";
                rmChip.setAttribute("aria-label", `Remove ${work.title} ${chipLabel}`);
                rmChip.append(svgIcon("M4 4l8 8M12 4l-8 8", 9));
                rmChip.onclick = () => removeLayer(entry.id, `${work.title} — ${chipLabel}`);
                chip.append(openChip, dlChip, rmChip);
                rail.append(chip);
              }
              card.append(wHead, rail);
              list.append(card);
            }
          }

          if (group.hiddenCount > 0) {
            list.append(
              btn("gp-spaces-more-btn", `Show ${group.hiddenCount} more`, () => {
                state.spacesExpandedGroups.add(group.id);
                renderSpacesSheetBody();
              }),
            );
          } else if (
            !q &&
            group.totalWorks > SPACE_GROUP_PREVIEW_LIMIT &&
            state.spacesExpandedGroups.has(group.id)
          ) {
            list.append(
              btn("gp-spaces-more-btn", "Show less", () => {
                state.spacesExpandedGroups.delete(group.id);
                renderSpacesSheetBody();
              }),
            );
          }

          grpEl.append(gHead, list);
          body.append(grpEl);
        }

        // Empty gateway when no external spaces are imported yet
        if (layers.length === 0 && !q) {
          const gw = el("div", "gp-spaces-gateway");
          gw.append(
            el(
              "p",
              "gp-spaces-gateway-copy",
              "Graph cross-reference packs, creeds, commentaries, or your imported .leaf files.",
            ),
            btn("gp-pill-btn is-active", "Browse Library", () => {
              state.spacesTab = "library";
              ensureLibraryCatalogLoaded();
              renderSpacesSheet();
            }),
          );
          body.append(gw);
        }

        // Inline Open Library cross-search while typing in Spaces
        const crossLibrary =
          q && catalog
            ? sortLibraryPacksWithStarred(
                catalog.packs.filter((pack) => matchesLibraryPackQuery(pack, q)),
                state.savedWorkspace?.starredLibraryPacks ?? [],
              )
            : [];
        if (crossLibrary.length > 0) {
          const libGrp = el("div", "gp-spaces-group");
          const libHead = el("div", "gp-spaces-group-head");
          libHead.append(
            el("span", "gp-spaces-group-label", "From Open Library"),
            el("span", "gp-spaces-group-count", String(crossLibrary.length)),
          );
          const libList = el("div", "gp-lib-list");
          for (const pack of crossLibrary.slice(0, 5)) {
            const r = renderPackRow(pack);
            if (r) libList.append(r);
          }
          libGrp.append(libHead, libList);
          if (crossLibrary.length > 5) {
            libGrp.append(
              btn("gp-spaces-more-btn", `View all ${crossLibrary.length} in Library`, () => {
                state.spacesTab = "library";
                renderSpacesSheet();
              }),
            );
          }
          body.append(libGrp);
        }

        // Built-in sample presets
        const matchingPresets = PRESETS.filter(
          (p) =>
            p.id !== "blame-violation" &&
            (!q || `${p.label} ${p.id} sample preset`.toLowerCase().includes(q)),
        );
        if (matchingPresets.length > 0) {
          const sampleGrp = el("div", "gp-spaces-group");
          const sHead = el("div", "gp-spaces-group-head");
          sHead.append(
            el("span", "gp-spaces-group-label", "Samples"),
            el("span", "gp-spaces-group-count", String(matchingPresets.length)),
          );
          const sList = el("div", "gp-spaces-group-list");
          for (const preset of matchingPresets) {
            const isActive = activeData.kind === "preset" && activeData.sourceId === preset.id;
            const row = el("div", `gp-space-row${isActive ? " is-active" : ""}`);
            const mainBtn = el("button", "gp-space-row-main");
            mainBtn.type = "button";
            const chk = el("span", `gp-space-check${isActive ? " is-on" : ""}`);
            if (isActive) chk.append(svgIcon("M3 8.5l3 3 7-7", 11));
            mainBtn.append(
              chk,
              el("span", "gp-space-label", preset.label),
              el("span", "gp-space-meta", "Sample"),
            );
            mainBtn.onclick = () => {
              state.ephemeralPack = null;
              state.sourceId = preset.id;
              state.overlayPersonal = false;
              state.spacesOpen = false;
              resetScopeForNewSource();
              renderAll();
            };
            const sharePresetBtn = el("button", "gp-space-remove");
            sharePresetBtn.type = "button";
            sharePresetBtn.setAttribute("aria-label", `Copy link to ${preset.label}`);
            sharePresetBtn.title = `Copy shareable graph link for ${preset.label}`;
            sharePresetBtn.append(svgIcon(LINK_ICON_PATH, 11));
            sharePresetBtn.onclick = () => {
              const shareUrl = buildGraphShareUrl(
                window.location.origin,
                { target: { kind: "preset", presetId: preset.id } },
                state.libraryCatalog,
              );
              void copyShareUrl(shareUrl, `Copied link to ${preset.label}`);
            };
            row.append(mainBtn, sharePresetBtn);
            sList.append(row);
          }
          sampleGrp.append(sHead, sList);
          body.append(sampleGrp);
        }

        if (
          q &&
          !showMyNotes &&
          groupedSpaces.length === 0 &&
          crossLibrary.length === 0 &&
          matchingPresets.length === 0
        ) {
          body.append(
            el("div", "gp-spaces-empty", `No spaces or library packs match “${state.spacesQuery.trim()}”.`),
          );
        }

        bodyHost.append(body);
      } else {
        // Library tab
        const panel = el("div", "gp-spaces-library");
        const catRow = el("div", "gp-lib-cat-row");
        catRow.setAttribute("role", "group");
        catRow.setAttribute("aria-label", "Library categories");
        for (const cat of LIBRARY_CATEGORIES) {
          catRow.append(
            btn(
              `gp-pill-btn gp-lib-cat-pill${state.libraryCategory === cat.id ? " is-active" : ""}`,
              cat.label,
              () => {
                state.libraryCategory = cat.id;
                renderSpacesSheetBody();
              },
            ),
          );
        }
        panel.append(catRow);

        const summaryText = catalog
          ? `${catalog.totals.packs} packs · ${catalog.totals.files} .leaf files · ${formatLibraryBytes(catalog.totals.brBytes)} Brotli-11`
          : "Hosted compressed on R2";
        panel.append(el("div", "gp-lib-summary", summaryText));

        if (state.libraryLoading) {
          panel.append(el("div", "gp-spaces-empty", "Loading Open .leaf Library…"));
        } else if (!catalog) {
          const retryWrap = el("div", "gp-spaces-empty");
          retryWrap.append(
            document.createTextNode("Open .leaf Library unavailable. "),
            btn("gp-pill-btn", "Retry", () => ensureLibraryCatalogLoaded(true)),
          );
          panel.append(retryWrap);
        } else {
          const filteredPacks = sortLibraryPacksWithStarred(
            catalog.packs.filter((pack) => {
              if (state.libraryCategory !== "all" && pack.category !== state.libraryCategory) return false;
              return matchesLibraryPackQuery(pack, q);
            }),
            state.savedWorkspace?.starredLibraryPacks ?? [],
          );
          if (filteredPacks.length === 0) {
            panel.append(el("div", "gp-spaces-empty", "No matching library packs."));
          } else {
            const list = el("div", "gp-lib-list");
            for (const pack of filteredPacks) {
              const r = renderPackRow(pack);
              if (r) list.append(r);
            }
            panel.append(list);
          }
          const foot = el("div", "gp-lib-footer");
          const repoLink = el("a", "gp-lib-footer-link is-repo", "dpshde/interleaf-library");
          repoLink.href = LIBRARY_GITHUB_REPO_URL;
          repoLink.target = "_blank";
          repoLink.rel = "noreferrer";
          const rightLinks = el("div", "gp-lib-footer-links");
          const reqLink = el("a", "gp-lib-footer-link", "Requests");
          reqLink.href = LIBRARY_GITHUB_REQUESTS_URL;
          reqLink.target = "_blank";
          reqLink.rel = "noreferrer";
          const subLink = el("a", "gp-lib-footer-link", "Submit .leaf");
          subLink.href = LIBRARY_GITHUB_SUBMIT_URL;
          subLink.target = "_blank";
          subLink.rel = "noreferrer";
          rightLinks.append(reqLink, subLink);
          foot.append(repoLink, rightLinks);
          panel.append(foot);
        }
        bodyHost.append(panel);
      }
    };

    refreshSpacesBodyFn = renderSpacesSheetBody;
    renderSpacesSheetBody();
  };

  const renderTopbar = () => {
    topbar.innerHTML = "";
    const activeData = getActiveSourceData();

    const left = el("div", "gp-topbar-left");
    const back = el("a", "gp-back-link");
    const backLayerName = activeData.layer?.name ?? (activeData.isEphemeralShared ? activeData.filename : null);
    back.href = backLayerName
      ? `/?openLayer=${encodeURIComponent(backLayerName)}`
      : "/";
    if (activeData.isEphemeralShared) {
      back.onclick = (e) => {
        e.preventDefault();
        void persistEphemeralPackToSpaces(true).then((savedName) => {
          window.location.href = savedName ? `/?openLayer=${encodeURIComponent(savedName)}` : "/";
        });
      };
    }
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
        renderAll();
      };
      seg.append(b);
    };
    addTab("xrefs", "Cross-References", "M3 8h3M10 8h3M6 8a2 2 0 1 0 4 0a2 2 0 1 0-4 0M3 4l3 3M13 12l-3-3");
    addTab("history", "History", "M4 3v10M4 6a2 2 0 1 0 0-.01M12 6a2 2 0 1 0 0-.01M6 6h4M12 8v5");

    const right = el("div", "gp-topbar-right");
    const layerCount = (state.savedWorkspace?.layers ?? []).length;
    const triggerBtn = el(
      "button",
      `gp-space-trigger${state.spacesOpen ? " is-open" : ""}${activeData.kind === "layer" || activeData.kind === "pack" ? " is-library" : ""}`,
    );
    triggerBtn.type = "button";
    triggerBtn.setAttribute("aria-haspopup", "dialog");
    triggerBtn.setAttribute("aria-expanded", state.spacesOpen ? "true" : "false");
    triggerBtn.title = "Switch study space or browse Open .leaf Library";
    const trigLabel = el(
      "span",
      "gp-space-trigger-label",
      state.sharedPackLoading ? `Loading ${state.sharedPackLoading}…` : activeData.label,
    );
    triggerBtn.append(trigLabel);
    if ((activeData.kind === "layer" || activeData.kind === "pack") && state.overlayPersonal) {
      triggerBtn.append(el("span", "gp-space-trigger-badge", "+ Notes"));
    } else if (layerCount > 0 && activeData.kind === "workspace") {
      triggerBtn.append(el("span", "gp-space-trigger-count", `+${layerCount}`));
    }
    triggerBtn.append(svgIcon("M4 6l4 4 4-4", 12));
    triggerBtn.onclick = () => {
      state.spacesOpen = !state.spacesOpen;
      if (state.spacesOpen) ensureLibraryCatalogLoaded();
      renderTopbar();
      renderSpacesSheet();
    };

    const themeBtn = el("button", "gp-icon-btn");
    themeBtn.type = "button";
    themeBtn.setAttribute(
      "aria-label",
      state.theme === "paper" ? "Switch to Matte Sumi Ink theme" : "Switch to Paper Light theme",
    );
    themeBtn.title = state.theme === "paper" ? "Switch to Ink theme" : "Switch to Paper theme";
    themeBtn.append(
      svgIcon(
        state.theme === "paper"
          ? "M8 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
          : "M12.5 9.8A5.2 5.2 0 0 1 6.2 3.5a5.5 5.5 0 1 0 6.3 6.3Z",
        14,
      ),
    );
    themeBtn.onclick = () => {
      state.theme = state.theme === "paper" ? "ink" : "paper";
      shell.className = `gp-shell theme-${state.theme}`;
      atlasController.setTheme(state.theme);
      patchWorkspace({ theme: state.theme });
      renderTopbar();
    };

    const inspectorToggleBtn = el("button", `gp-icon-btn${state.inspectorOpen ? " is-active" : ""}`);
    inspectorToggleBtn.type = "button";
    inspectorToggleBtn.setAttribute("aria-label", state.inspectorOpen ? "Hide inspector" : "Show inspector");
    inspectorToggleBtn.setAttribute("aria-pressed", state.inspectorOpen ? "true" : "false");
    inspectorToggleBtn.title = state.inspectorOpen ? "Hide inspector panel" : "Show inspector panel";
    inspectorToggleBtn.append(svgIcon("M2.5 3.5h11v9h-11zM10 3.5v9", 14));
    inspectorToggleBtn.onclick = () => {
      state.inspectorOpen = !state.inspectorOpen;
      main.classList.toggle("is-inspector-hidden", !state.inspectorOpen);
      renderTopbar();
      if (isAtlasActive()) globalThis.requestAnimationFrame?.(() => atlasController.fit());
    };

    right.append(triggerBtn, themeBtn, inspectorToggleBtn);
    topbar.append(left, seg, right);
  };

  const renderToolbar = (data: ActiveSourceData) => {
    toolbar.innerHTML = "";
    const leftGroup = el("div", "gp-filter-group");

    if (state.sharedPackLoading) {
      leftGroup.append(el("span", "gp-muted-note", `Loading ${state.sharedPackLoading} from Open .leaf Library…`));
      toolbar.append(leftGroup);
      return;
    }
    if (state.sharedPackError) {
      leftGroup.append(
        el("span", "gp-muted-note", state.sharedPackError),
        btn("gp-pill-btn is-active", "Browse Library", () => {
          state.spacesOpen = true;
          state.spacesTab = "library";
          ensureLibraryCatalogLoaded();
          renderTopbar();
          renderSpacesSheet();
        }),
      );
      toolbar.append(leftGroup);
      return;
    }

    if (state.tab === "xrefs") {
      // 0. View mode switcher: whole-work Atlas (<canvas>) vs local Diagram (pele Mermaid)
      const modeSeg = el("div", "gp-segmented gp-segmented-sm");
      modeSeg.append(
        btn(
          `gp-seg-btn${state.viewMode === "atlas" ? " is-active" : ""}`,
          "Atlas",
          () => {
            if (state.viewMode === "atlas") return;
            state.viewMode = "atlas";
            renderAll();
          },
          "Whole-work hotspot & cross-reference constellation",
        ),
        btn(
          `gp-seg-btn${state.viewMode === "diagram" ? " is-active" : ""}`,
          "Diagram",
          () => {
            if (state.viewMode === "diagram") return;
            const prepared = getPreparedAtlas(data);
            const activeNode = state.atlasSelectedId ? prepared.nodeById.get(state.atlasSelectedId) : null;
            switchToDiagramFromAtlas({
              bookCode: activeNode?.book ?? state.bookScope,
              chapterRef: activeNode?.chapterRef ?? state.chapterScope,
              ref: activeNode?.topChild ?? null,
            });
          },
          "Detailed passage flowchart (Mermaid / pele)",
        ),
      );
      leftGroup.append(modeSeg);

      if (state.viewMode === "atlas") {
        const atlas = getAtlasForSource(data);
        const effGran = getEffectiveAtlasGranularity(atlas);

        const granSeg = el("div", "gp-segmented gp-segmented-sm");
        for (const [gid, glbl] of [
          ["books", "Books"],
          ["chapters", "Chapters"],
          ["passages", "Passages"],
        ] as const) {
          granSeg.append(
            btn(`gp-seg-btn${effGran === gid ? " is-active" : ""}`, glbl, () => {
              state.atlasGranularity = gid;
              state.atlasGranularityExplicit = true;
              renderAll();
            }),
          );
        }
        leftGroup.append(granSeg);

        const searchWrap = el("div", "gp-filter-search-wrap");
        const searchIn = el("input", "gp-text-input gp-filter-search");
        searchIn.type = "search";
        searchIn.value = state.query;
        searchIn.placeholder = "Filter…";
        searchIn.setAttribute("aria-label", "Filter atlas passages or books");
        searchIn.oninput = () => {
          state.query = searchIn.value;
          atlasController.setFilters(state.query, state.bookScope);
          if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
          searchDebounceTimer = window.setTimeout(() => {
            syncBrowserUrl(getActiveSourceData());
          }, 180);
        };
        searchIn.onkeydown = (e) => {
          if (e.key === "Enter" && state.query.trim()) {
            const prepared = getPreparedAtlas(getActiveSourceData());
            const qLow = state.query.trim().toLowerCase();
            const firstMatch = prepared.nodes.find((nd) =>
              `${nd.id} ${nd.label} ${nd.shortLabel} ${nd.book}`.toLowerCase().includes(qLow),
            );
            if (firstMatch) {
              state.atlasSelectedId = firstMatch.id;
              atlasController.setSelectedId(firstMatch.id);
              atlasController.centerOnNode(firstMatch.id);
              renderInspectorAndFooter();
            }
          }
        };
        searchWrap.append(searchIn);
        leftGroup.append(searchWrap);

        if (data.isEphemeralShared) {
          const saveBtn = btn(
            "gp-pill-btn",
            state.savingFullPack ? "Saving…" : "Save to Spaces",
            () => {
              void persistEphemeralPackToSpaces(false);
            },
            "Download and save the complete full .leaf file into your local Interleaf Spaces",
          );
          saveBtn.disabled = state.savingFullPack;
          leftGroup.append(saveBtn);
        }

        const rightAtlas = el("div", "gp-filter-group");
        const preparedForLegend = getPreparedAtlas(data);
        const hasDcNodes = preparedForLegend.nodes.some((nd) => nd.testament === "DC");
        const legend = el("div", "gp-legend");
        const swatches: [string, string][] = [
          ["is-ot", "OT"],
          ["is-nt", "NT"],
        ];
        if (hasDcNodes) swatches.push(["is-dc", "DC"]);
        for (const [swCls, lbl] of swatches) {
          const it = el("span", "gp-legend-item");
          it.append(el("span", `gp-legend-swatch ${swCls}`), document.createTextNode(lbl));
          legend.append(it);
        }
        rightAtlas.append(legend);
        toolbar.append(leftGroup, rightAtlas);
        return;
      }

      const largeIdx = data.isLargeIndexed ? ensureLargeLayerScope(data) : null;
      const graph = getXrefGraph(data);

      // 1. Book scope selector (when multi-book or Rust-indexed large file)
      const bookOptions = largeIdx
        ? largeIdx.books.map((b) => ({
            code: b.code,
            name: BOOK_BY_CODE.get(b.code)?.name ?? b.code,
            count: b.blocks,
          }))
        : graph.availableBooks;

      if (bookOptions.length > 1 || (largeIdx && bookOptions.length > 0)) {
        const bookSelect = el("select", "gp-select gp-scope-select");
        bookSelect.setAttribute("aria-label", "Filter by Bible book");
        if (!largeIdx) {
          const allOpt = el("option", undefined, `All books (${bookOptions.length})`);
          allOpt.value = "";
          allOpt.selected = !state.bookScope;
          bookSelect.append(allOpt);
        }
        for (const b of bookOptions) {
          const opt = el("option", undefined, `${b.name} (${b.count})`);
          opt.value = b.code;
          opt.selected = state.bookScope === b.code;
          bookSelect.append(opt);
        }
        bookSelect.onchange = () => {
          state.bookScope = bookSelect.value || null;
          state.chapterScope = null;
          state.userClearedBookChapter = false;
          state.chainName = null;
          state.hopScope = "all";
          state.selectedNodeId = null;
          state.budgetCenterNodeId = null;
          renderAll();
        };
        leftGroup.append(bookSelect);
      }

      // 2. Chapter scope selector (when a single book is selected OR single-book file has >1 chapters)
      const activeSingleBook =
        state.bookScope ?? (bookOptions.length === 1 ? bookOptions[0].code : null);
      const chapterOptions = largeIdx
        ? (largeIdx.books.find((b) => b.code === activeSingleBook)?.chapters ?? []).map((ch) => ({
            ref: `${activeSingleBook}.${ch}`,
            chapter: ch,
            count: null as number | null,
          }))
        : activeSingleBook
          ? graph.availableChapters.map((c) => ({ ref: c.ref, chapter: c.chapter, count: c.count }))
          : [];

      if (activeSingleBook && chapterOptions.length > 1) {
        const chapSelect = el("select", "gp-select gp-scope-select");
        chapSelect.setAttribute("aria-label", "Filter by chapter");
        const allChOpt = el("option", undefined, `All ch. (${chapterOptions.length})`);
        allChOpt.value = "";
        allChOpt.selected = !state.chapterScope;
        chapSelect.append(allChOpt);
        for (const c of chapterOptions) {
          const lbl = c.count !== null ? `Ch ${c.chapter} (${c.count})` : `Ch ${c.chapter}`;
          const opt = el("option", undefined, lbl);
          opt.value = c.ref;
          opt.selected = state.chapterScope === c.ref;
          chapSelect.append(opt);
        }
        chapSelect.onchange = () => {
          state.chapterScope = chapSelect.value || null;
          state.userClearedBookChapter = !chapSelect.value;
          state.hopScope = "all";
          state.selectedNodeId = null;
          state.budgetCenterNodeId = null;
          renderAll();
        };
        leftGroup.append(chapSelect);
      }

      // 3. Chain / Doctrine selector (e.g. Westminster Confession 442 chains, Heidelberg 298 chains)
      if (graph.availableChains.length > 1) {
        const chainSelect = el("select", "gp-select gp-chain-select");
        chainSelect.setAttribute("aria-label", "Filter by doctrinal chain");
        const allCh = el("option", undefined, `All chains (${graph.availableChains.length})`);
        allCh.value = "";
        allCh.selected = !state.chainName;
        chainSelect.append(allCh);
        for (const ch of graph.availableChains) {
          const shortName = ch.name.length > 42 ? ch.name.slice(0, 40).trimEnd() + "…" : ch.name;
          const opt = el("option", undefined, `${shortName} (${ch.count})`);
          opt.value = ch.name;
          opt.selected = state.chainName === ch.name;
          chainSelect.append(opt);
        }
        chainSelect.onchange = () => {
          state.chainName = chainSelect.value || null;
          state.hopScope = "all";
          state.selectedNodeId = null;
          state.budgetCenterNodeId = null;
          renderAll();
        };
        leftGroup.append(chainSelect);
      }

      // 4. Filter / Jump search input (shown for library spaces or larger studies > 20 passages)
      if (
        graph.totalUnfilteredNodes > 20 ||
        graph.allDocRefs.size > 20 ||
        data.kind === "layer" ||
        data.kind === "pack" ||
        state.query.length > 0
      ) {
        const searchWrap = el("div", "gp-filter-search-wrap");
        const searchIn = el("input", "gp-text-input gp-filter-search");
        searchIn.type = "search";
        searchIn.value = state.query;
        searchIn.placeholder = "Filter…";
        searchIn.setAttribute("aria-label", "Filter passages, tags, or chains");
        searchIn.oninput = () => {
          state.query = searchIn.value;
          if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
          searchDebounceTimer = window.setTimeout(() => {
            state.selectedNodeId = null;
            state.budgetCenterNodeId = null;
            renderGraphAndInspectorOnly();
          }, 140);
        };
        searchIn.onkeydown = (e) => {
          if (e.key === "Enter") {
            if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
            state.selectedNodeId = null;
            state.budgetCenterNodeId = null;
            renderGraphAndInspectorOnly();
          }
        };
        searchWrap.append(searchIn);
        leftGroup.append(searchWrap);
      }

      // 5. Provenance segmented filter (always shown on personal/preset/overlaid views; compact on pure source packs)
      const isPureSingleSource = (data.kind === "layer" || data.kind === "pack") && !state.overlayPersonal;
      if (!isPureSingleSource) {
        const seg = el("div", "gp-segmented gp-segmented-sm");
        for (const [id, lbl] of [
          ["all", "All"],
          ["trusted", "Human"],
          ["ai", "Proposed AI"],
          ["source", "Sources"],
        ] as const) {
          seg.append(
            btn(`gp-seg-btn${state.provenance === id ? " is-active" : ""}`, lbl, () => {
              state.provenance = id;
              renderAll();
            }),
          );
        }
        leftGroup.append(seg);
      }

      // 6. Edge kind filter (only when 2+ edge kinds actually exist in the file)
      if (graph.availableEdgeKinds.length >= 2) {
        const edgeSeg = el("div", "gp-segmented gp-segmented-sm");
        const labels: Record<EdgeKindFilter, string> = {
          all: "All links",
          xref: "Xrefs",
          chain: "Chains",
          inline: "Notes",
        };
        for (const id of ["all", ...graph.availableEdgeKinds] as const) {
          edgeSeg.append(
            btn(`gp-seg-btn${state.edgeKind === id ? " is-active" : ""}`, labels[id], () => {
              state.edgeKind = id;
              state.selectedNodeId = null;
              renderAll();
            }),
          );
        }
        leftGroup.append(edgeSeg);
      }

      // 7. Overlay "+ My notes" toggle when viewing a library space alongside a personal study
      if ((data.kind === "layer" || data.kind === "pack") && data.personalSource.trim().length > 0) {
        leftGroup.append(
          btn(
            `gp-pill-btn${state.overlayPersonal ? " is-active" : ""}`,
            state.overlayPersonal ? "My notes + Library" : "+ My notes",
            () => {
              state.overlayPersonal = !state.overlayPersonal;
              if (!state.overlayPersonal && state.provenance !== "all") {
                state.provenance = "all";
              }
              renderAll();
            },
            "Overlay your personal study.leaf marks, notes, and cross-references onto this library graph",
          ),
        );
      }

      if (data.isEphemeralShared) {
        const saveBtn = btn(
          "gp-pill-btn",
          state.savingFullPack ? "Saving full .leaf…" : "Save to Spaces",
          () => {
            void persistEphemeralPackToSpaces(false);
          },
          "Save this shared library pack into your local Interleaf Spaces",
        );
        saveBtn.disabled = state.savingFullPack;
        leftGroup.append(saveBtn);
      }

      // 8. Active isolation chips (1-hop / 2-hop / isolated chain)
      if (state.hopScope !== "all") {
        const focusedLabel = state.selectedNodeId
          ? (graph.nodeById.get(state.selectedNodeId)?.label ?? "Selection")
          : "Selection";
        leftGroup.append(
          btn(
            "gp-pill-btn is-active",
            `${state.hopScope}-hop: ${focusedLabel} ×`,
            () => {
              state.hopScope = "all";
              renderAll();
            },
            "Clear local hop filter",
          ),
        );
      }
      if (state.chainName && graph.availableChains.length <= 1) {
        const shortChain =
          state.chainName.length > 26 ? state.chainName.slice(0, 24).trimEnd() + "…" : state.chainName;
        leftGroup.append(
          btn(
            "gp-pill-btn is-active",
            `${shortChain} ×`,
            () => {
              state.chainName = null;
              renderAll();
            },
            "Clear chain isolation",
          ),
        );
      }
    } else if (data.isWorkspace) {
      const h = getHistoryGraph(data);
      const row = el("div", "gp-commit-input-row");
      const input = el("input", "gp-text-input");
      input.type = "text";
      input.value = state.commitDraft;
      input.placeholder = h.hasWorkingChanges ? "Snapshot message..." : "Working tree matches HEAD";
      input.oninput = () => {
        state.commitDraft = input.value;
      };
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
        state.commitDraft = "";
        state.selectedCommitId = `c${state.savedWorkspace?.commits?.length ?? 1}`;
        showToast(`Committed "${msg}"`);
        renderAll();
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter") doCommit();
      };
      row.append(
        input,
        btn(
          `gp-pill-btn${h.hasWorkingChanges ? " is-active" : ""}`,
          h.savedCommitCount === 0 ? "Commit first snapshot" : "Commit snapshot",
          doCommit,
        ),
      );
      leftGroup.append(row);
    } else if (data.kind === "layer" || data.kind === "pack") {
      const h = getHistoryGraph(data);
      const note = el(
        "span",
        "gp-muted-note",
        h.savedCommitCount > 1
          ? `${data.label} — showing ${h.savedCommitCount} saved revisions.`
          : `${data.label} — reference library snapshot.`,
      );
      leftGroup.append(note);
      if (data.personalSource.trim()) {
        leftGroup.append(
          btn("gp-pill-btn", "View My notes history", () => {
            state.sourceId = "workspace";
            state.selectedCommitId = null;
            renderAll();
          }),
        );
      }
    } else {
      leftGroup.append(
        el(
          "span",
          "gp-muted-note",
          "Sample study file — switch to My notes to commit and diff local Git snapshots.",
        ),
      );
    }

    const rightGroup = el("div", "gp-filter-group");
    if (state.tab === "xrefs") {
      const isPureSingleSource = (data.kind === "layer" || data.kind === "pack") && !state.overlayPersonal;
      if (!isPureSingleSource) {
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
    }

    toolbar.append(leftGroup, rightGroup);
  };

  const renderScopeNotice = (data: ActiveSourceData) => {
    scopeNotice.innerHTML = "";
    if (state.tab !== "xrefs" || state.viewMode === "atlas" || state.sharedPackLoading || state.sharedPackError) {
      scopeNotice.style.display = "none";
      return;
    }
    const g = getXrefGraph(data);
    const showNotice = g.truncated || g.isAnnotatedFallback || data.isLargeIndexed;
    if (!showNotice) {
      scopeNotice.style.display = "none";
      return;
    }

    scopeNotice.style.display = "flex";
    const left = el("div", "gp-scope-notice-text");
    const selectedNode = state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined;
    const anchorNode = g.budgetAnchorNodeId ? g.nodeById.get(g.budgetAnchorNodeId) : selectedNode;

    if (g.isAnnotatedFallback) {
      const scopeDesc = state.chapterScope
        ? humanRefLabel(state.chapterScope)
        : state.bookScope
          ? bookDisplayName(state.bookScope)
          : data.label;
      left.textContent = g.truncated
        ? `No cross-reference links in ${scopeDesc} — showing ${g.nodes.length} of ${g.totalScopeNodes} annotated passages`
        : `No cross-reference links in ${scopeDesc} — showing ${g.nodes.length} annotated passage${g.nodes.length === 1 ? "" : "s"}`;
    } else if (g.truncated) {
      const focusPart = anchorNode ? ` · focused on ${anchorNode.label}` : "";
      left.textContent = `Showing ${g.nodes.length} of ${g.totalScopeNodes.toLocaleString()} passages (${g.edges.length} of ${g.totalScopeEdges.toLocaleString()} links)${focusPart}`;
    } else if (data.isLargeIndexed) {
      const idx = getScopeIndexForLargeSource(data.source);
      const scopeDesc = state.chapterScope
        ? humanRefLabel(state.chapterScope)
        : state.bookScope
          ? bookDisplayName(state.bookScope)
          : data.label;
      left.textContent = `Indexed ${idx.totalBlocks.toLocaleString()} blocks across ${idx.books.length} books · viewing ${scopeDesc}`;
    }

    const actions = el("div", "gp-scope-notice-actions");
    if (g.truncated && selectedNode && !state.chapterScope && selectedNode.chapterRef) {
      actions.append(
        btn("gp-scope-notice-btn", `Narrow to ${humanRefLabel(selectedNode.chapterRef)}`, () => {
          state.bookScope = selectedNode.book;
          state.chapterScope = selectedNode.chapterRef;
          state.userClearedBookChapter = false;
          renderAll();
        }),
      );
    }
    if (g.truncated && !g.isAnnotatedFallback && state.hopScope === "all" && selectedNode) {
      actions.append(
        btn("gp-scope-notice-btn", "1-hop focus", () => {
          state.budgetCenterNodeId = selectedNode.nodeId;
          state.hopScope = "1";
          renderAll();
        }),
      );
    }

    scopeNotice.append(left, actions);
  };

  const renderGraphSvg = (data: ActiveSourceData) => {
    if (state.sharedPackLoading) {
      stageViewport.style.display = "block";
      atlasHost.style.display = "none";
      lastGraphRenderKey = `loading|${state.sharedPackLoading}`;
      stageCanvas.innerHTML = "";
      stageCanvas.append(el("div", "gp-banner gp-loading-banner", `Loading ${state.sharedPackLoading}…`));
      naturalW = 0;
      naturalH = 0;
      fitCanvas();
      return;
    }
    if (state.sharedPackError) {
      stageViewport.style.display = "block";
      atlasHost.style.display = "none";
      lastGraphRenderKey = `err|${state.sharedPackError}`;
      stageCanvas.innerHTML = "";
      stageCanvas.append(el("div", "gp-banner gp-loading-banner", state.sharedPackError));
      naturalW = 0;
      naturalH = 0;
      fitCanvas();
      return;
    }

    if (isAtlasActive()) {
      stageViewport.style.display = "none";
      atlasHost.style.display = "block";
      if (dirBtnEl) {
        dirBtnEl.textContent = state.atlasLayout === "ring" ? "Ring" : "Constellation";
        dirBtnEl.title = "Switch Constellation / Bible Ring layout";
      }
      const prepared = getPreparedAtlas(data);
      const atlasRenderKey = `atlas|${cachedPreparedAtlasKey}`;
      const isNewData = atlasRenderKey !== lastGraphRenderKey;
      lastGraphRenderKey = atlasRenderKey;
      atlasController.setTheme(state.theme);
      atlasController.setFilters(state.query, state.bookScope);
      atlasController.setData(prepared, state.atlasLayout, {
        resetView: isNewData,
        selectedId: state.atlasSelectedId,
      });
      if (zoomReadoutEl) zoomReadoutEl.textContent = `${atlasController.getZoomPercent()}%`;
      return;
    }

    stageViewport.style.display = "block";
    atlasHost.style.display = "none";
    if (dirBtnEl) {
      dirBtnEl.textContent = state.direction;
      dirBtnEl.title = "Switch horizontal (LR) / vertical (TB) layout";
    }
    if (state.tab === "xrefs") getXrefGraph(data);
    const graphKey =
      state.tab === "xrefs"
        ? `xrefs|${cachedXrefKey}|${state.direction}`
        : `history|${data.sourceId}|${state.direction}|${getHistoryGraph(data).commits.map((c) => c.commitId + c.message).join(",")}`;

    if (graphKey === lastGraphRenderKey) {
      syncSelectionClassesInSvg();
      return;
    }
    lastGraphRenderKey = graphKey;

    try {
      const rendered = render(getMermaidSource(data), {
        fontFamily: "Source Sans 3, -apple-system, sans-serif",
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
      stageCanvas.append(
        el(
          "div",
          "gp-banner",
          `Could not render diagram: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  };

  const renderFooterAndDrawer = (data: ActiveSourceData) => {
    footerBar.innerHTML = "";
    if (state.sharedPackLoading || state.sharedPackError) {
      footerBar.append(
        el(
          "span",
          "gp-stats",
          state.sharedPackLoading ? `Loading ${state.sharedPackLoading}…` : "Library pack unavailable",
        ),
      );
      mermaidDrawer.style.display = "none";
      mermaidDrawer.innerHTML = "";
      return;
    }
    const inAtlas = isAtlasActive();
    const mermaid = inAtlas ? "" : getMermaidSource(data);

    const plural = (n: number, one: string, many: string) =>
      `${n.toLocaleString()} ${n === 1 ? one : many}`;

    let statsText: string;
    if (inAtlas) {
      const atlas = getAtlasForSource(data);
      const prepared = getPreparedAtlas(data);
      const primary =
        prepared.granularity === "books"
          ? plural(prepared.nodes.length, "book", "books")
          : prepared.granularity === "chapters"
            ? plural(prepared.nodes.length, "chapter", "chapters")
            : atlas.stats.passages > prepared.nodes.length
              ? `${prepared.nodes.length.toLocaleString()} of ${atlas.stats.passages.toLocaleString()} passages`
              : plural(prepared.nodes.length, "passage", "passages");
      const parts = [primary, plural(atlas.stats.totalLinks, "link", "links")];
      if (atlas.stats.notes > 0) parts.push(plural(atlas.stats.notes, "note", "notes"));
      statsText = parts.join(" · ");
    } else if (state.tab === "xrefs") {
      const g = getXrefGraph(data);
      if (g.isAnnotatedFallback) {
        const total = g.totalScopeNodes > g.nodes.length ? ` of ${g.totalScopeNodes.toLocaleString()}` : "";
        statsText = `${g.nodes.length}${total} annotated passages`;
      } else {
        const totalHint =
          g.totalUnfilteredNodes > g.nodes.length
            ? ` (of ${g.totalUnfilteredNodes.toLocaleString()})`
            : "";
        statsText = `${g.nodes.length} passages · ${g.edges.length} links${totalHint}`;
      }
    } else {
      const h = getHistoryGraph(data);
      statsText =
        h.savedCommitCount === 0
          ? "Working tree (0 saved snapshots)"
          : `${h.savedCommitCount} saved snapshot${h.savedCommitCount === 1 ? "" : "s"}${h.hasWorkingChanges ? " + working changes" : ""}`;
    }

    const actions = el("div", "gp-export-actions");
    const shareUrl = buildCurrentShareUrl(data);
    if (shareUrl) {
      const shareBtn = el(
        "button",
        `gp-pill-btn${state.copiedShareLink ? " is-active" : ""}`,
      );
      shareBtn.type = "button";
      shareBtn.title = "Copy shareable URL for this graph view";
      shareBtn.append(
        svgIcon(state.copiedShareLink ? "M3 8.5l3 3 7-7" : LINK_ICON_PATH, 12),
        document.createTextNode(state.copiedShareLink ? "Copied link" : "Share link"),
      );
      shareBtn.onclick = async () => {
        const latestUrl = buildCurrentShareUrl(getActiveSourceData());
        if (!latestUrl) return;
        const msg = state.overlayPersonal
          ? "Copied public library link (personal notes stay private)"
          : "Copied shareable graph link";
        const ok = await copyShareUrl(latestUrl, msg);
        if (ok) {
          state.copiedShareLink = true;
          renderFooterAndDrawer(getActiveSourceData());
          if (copiedShareTimer !== null) window.clearTimeout(copiedShareTimer);
          copiedShareTimer = window.setTimeout(() => {
            state.copiedShareLink = false;
            renderFooterAndDrawer(getActiveSourceData());
          }, 1800);
        }
      };
      actions.append(shareBtn);
    }

    const fileStem = data.filename.replace(/\.leaf$/i, "").replace(/[^a-z0-9._-]+/gi, "-") || "interleaf";
    if (inAtlas) {
      actions.append(
        btn(
          "gp-pill-btn",
          "Export PNG",
          () => {
            const dataUrl = atlasController.exportPngDataUrl(data.label, statsText);
            if (!dataUrl) return;
            const a = document.createElement("a");
            a.href = dataUrl;
            a.download = `${fileStem}-atlas.png`;
            a.click();
            showToast(`Exported ${fileStem}-atlas.png`);
          },
          "Download high-resolution editorial PNG of this whole-work Atlas",
        ),
      );
      if (data.packMeta?.path) {
        const dlLeaf = el("a", "gp-pill-btn gp-lib-dl-btn");
        dlLeaf.href = resolveLibraryUrl(data.packMeta.path, true);
        dlLeaf.download = sanitizeLayerFilename(`${data.packMeta.id.replace(/_/g, "-")}.leaf`);
        dlLeaf.setAttribute("aria-label", `Download ${data.label} .leaf`);
        dlLeaf.title = `Download complete full ${data.label} .leaf file`;
        dlLeaf.append(svgIcon("M8 2v8M5 7l3 3 3-3M3 13h10", 12));
        actions.append(dlLeaf);
      }
      footerBar.append(el("span", "gp-stats", statsText), actions);
      mermaidDrawer.style.display = "none";
      mermaidDrawer.innerHTML = "";
      return;
    }

    actions.append(
      btn(
        `gp-pill-btn${state.showMermaidDrawer ? " is-active" : ""}`,
        "Mermaid",
        () => {
          state.showMermaidDrawer = !state.showMermaidDrawer;
          renderFooterAndDrawer(getActiveSourceData());
        },
        "Inspect or copy Mermaid source for pele.run / Obsidian / GitHub",
      ),
    );

    if (state.tab === "xrefs") {
      actions.append(
        btn(
          "gp-pill-btn",
          "Export .canvas",
          () => {
            const g = getXrefGraph(data);
            const outName = `${fileStem}-xrefs.canvas`;
            downloadBlobFile(outName, emitXrefJsonCanvas(g, state.translation), "application/json;charset=utf-8");
            showToast(`Downloaded ${outName} (${g.nodes.length} nodes)`);
          },
          "Export JSON Canvas v1.0 for Obsidian and OSS canvas viewers",
        ),
      );
    } else {
      actions.append(
        btn(
          "gp-pill-btn",
          "Export Git (.bundle)",
          async () => {
            const count = await exportGitBundleFile({
              filename: `${fileStem}.bundle`,
              authorName: getParsedDocForSource(data).header.by ?? "human:reader",
              commits: data.commits,
              currentSource: data.source,
              currentLayers: data.layers,
            });
            showToast(`Exported Git bundle (${count} commit${count === 1 ? "" : "s"})`);
          },
          "Download standard Git repository bundle",
        ),
      );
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

  const makeTestamentTick = (testament: string): HTMLSpanElement => {
    const cls =
      testament === "NT" ? "is-nt" : testament === "DC" ? "is-dc" : "is-ot";
    const tick = el("span", `gp-t-tick ${cls}`);
    tick.title = testament;
    return tick;
  };

  const formatCount = (n: number, one: string, many: string): string =>
    `${n.toLocaleString()} ${n === 1 ? one : many}`;

  const makeChevronSpan = (): HTMLSpanElement => {
    const wrap = el("span", "gp-fold-chevron");
    wrap.setAttribute("aria-hidden", "true");
    wrap.append(svgIcon("M4 6l4 4 4-4", 12));
    return wrap;
  };

  const appendCollapsibleTierHeader = (
    sec: HTMLElement,
    title: string,
    sectionKey: string,
  ): boolean => {
    const isOpen = !state.collapsedSections.has(sectionKey);
    const btnHead = el("button", `gp-tier-toggle${isOpen ? " is-open" : ""}`);
    btnHead.type = "button";
    btnHead.setAttribute("aria-expanded", isOpen ? "true" : "false");
    btnHead.append(el("h3", "gp-section-title", title), makeChevronSpan());
    btnHead.onclick = () => {
      if (state.collapsedSections.has(sectionKey)) state.collapsedSections.delete(sectionKey);
      else state.collapsedSections.add(sectionKey);
      renderInspectorAndFooter();
    };
    sec.append(btnHead);
    return isOpen;
  };

  const appendCollapsibleScripture = (
    parent: HTMLElement,
    opts: {
      readonly refLabel: string;
      readonly verses: readonly { readonly label: string; readonly text: string }[];
      readonly marks?: readonly MarkArtifact[];
      readonly tags?: readonly string[];
      readonly translation: Translation;
      readonly defaultExpanded: boolean;
      readonly loadingText?: string;
    },
  ) => {
    const isExpanded = state.versesExpanded ?? opts.defaultExpanded;
    const wrap = el("div", "gp-scripture-fold");
    const card = el("div", `gp-fold-card${isExpanded ? " is-open" : ""}`);

    const headBtn = el("button", "gp-fold-head");
    headBtn.type = "button";
    headBtn.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    headBtn.title = isExpanded ? "Collapse verse text" : "Expand verse text";

    const topRow = el("div", "gp-fold-head-top");
    const leftPart = el("span", "gp-fold-head-left");
    leftPart.append(
      el("span", "gp-fold-label", "Scripture"),
      el("span", "gp-fold-ref", opts.refLabel),
    );
    const rightPart = el("span", "gp-fold-head-right");
    const countPart = opts.verses.length > 0 ? `${opts.verses.length} vv · ${opts.translation}` : opts.translation;
    rightPart.append(el("span", "gp-tr-tag", countPart), makeChevronSpan());
    topRow.append(leftPart, rightPart);
    headBtn.append(topRow);

    if (!isExpanded) {
      const teaserText =
        opts.verses.length > 0
          ? `${opts.verses[0].label} ${opts.verses.map((v) => v.text).join(" ")}`
          : (opts.loadingText ?? `Loading ${opts.refLabel} (${opts.translation})…`);
      headBtn.append(el("div", "gp-fold-teaser", teaserText));
    }

    headBtn.onclick = () => {
      state.versesExpanded = !isExpanded;
      renderInspectorAndFooter();
    };
    card.append(headBtn);

    if (isExpanded) {
      const body = el("div", "gp-fold-body");
      const matchedMarkIds = new Set<string>();
      const marks = opts.marks ?? [];
      if (opts.verses.length > 0) {
        const prose = el("div", "gp-scripture-prose");
        for (const v of opts.verses) {
          const p = el("p", "gp-scripture-verse");
          p.append(el("span", "gp-vnum", v.label));
          if (marks.length > 0) {
            appendVerseWithMarks(p, v.text, marks, matchedMarkIds);
          } else {
            p.append(document.createTextNode(v.text));
          }
          prose.append(p);
        }
        body.append(prose);
      } else {
        body.append(
          el("p", "gp-muted-note", opts.loadingText ?? `Loading ${opts.refLabel} (${opts.translation})…`),
        );
      }

      const unmatchedMarks = marks.filter((m) => !matchedMarkIds.has(m.id));
      if (unmatchedMarks.length > 0) {
        const markStrip = el("div", "gp-unmatched-marks");
        for (const m of unmatchedMarks) {
          const span = el("span", `gp-mark-quote gp-mark-${m.style}`, m.quote ?? `${m.style} mark`);
          span.title = formatActorDisplay(m.blame.by);
          markStrip.append(span);
        }
        body.append(markStrip);
      }

      const tags = opts.tags ?? [];
      if (tags.length > 0) {
        const footMeta = el("div", "gp-scripture-meta");
        const tagsWrap = el("span", "gp-inline-tags");
        for (const t of tags.slice(0, 12)) tagsWrap.append(el("span", "gp-tag-text", t));
        footMeta.append(tagsWrap);
        body.append(footMeta);
      }
      card.append(body);
    }

    wrap.append(card);
    parent.append(wrap);
  };

  const appendEditorialNoteItem = (
    parent: HTMLElement,
    opts: {
      readonly id: string;
      readonly text: string;
      readonly refBadge?: string | null;
      readonly authorLabel: string;
      readonly aiPill?: { readonly text: string; readonly verified: boolean } | null;
      readonly isAiBar?: boolean;
      readonly onGraphRefClick?: (canonicalRef: string) => boolean;
      readonly openLayerName?: string | null;
    },
  ) => {
    const rawLines = opts.text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const allBullets = rawLines.length > 0 && rawLines.every((l) => /^[-*•]\s+/.test(l));
    let headingLine: string | null = null;
    let bodyText = opts.text;

    if (
      !allBullets &&
      rawLines.length >= 2 &&
      rawLines[0].length <= 115 &&
      !/[.!?]$/.test(rawLines[0]) &&
      !/^[-*•]\s+/.test(rawLines[0])
    ) {
      headingLine = rawLines[0];
      bodyText = rawLines.slice(1).join("\n");
    }

    const isLong = bodyText.length > 260 || rawLines.length > 4;
    const isExpanded = !isLong || state.expandedNoteIds.has(opts.id);

    const item = el(
      "div",
      `gp-sidenote${opts.isAiBar ? " is-ai" : ""}${isExpanded && isLong ? " is-expanded" : ""}`,
    );

    const headRow = el("div", "gp-sidenote-head");
    if (opts.refBadge) {
      headRow.append(el("span", "gp-sidenote-ref", opts.refBadge));
    }
    if (opts.aiPill) {
      headRow.append(
        el("span", opts.aiPill.verified ? "gp-ai-pill is-verified" : "gp-ai-pill", opts.aiPill.text),
      );
    } else if (opts.authorLabel) {
      headRow.append(el("span", "gp-sidenote-author", opts.authorLabel));
    }
    if (headRow.childNodes.length > 0) {
      item.append(headRow);
    }

    if (headingLine) {
      const h = el("h4", "gp-note-title");
      appendTextWithAtRefs(h, headingLine, opts.onGraphRefClick, opts.openLayerName);
      item.append(h);
    }

    const bodyWrap = el("div", `gp-note-body${!isExpanded ? " is-clamped" : ""}`);
    appendFormattedNote(bodyWrap, bodyText, opts.onGraphRefClick, opts.openLayerName);
    item.append(bodyWrap);

    if (isLong) {
      const foot = el("div", "gp-sidenote-foot");
      foot.append(
        btn(
          "gp-note-expand-btn",
          isExpanded ? "Less" : "More",
          () => {
            if (state.expandedNoteIds.has(opts.id)) state.expandedNoteIds.delete(opts.id);
            else state.expandedNoteIds.add(opts.id);
            renderInspectorAndFooter();
          },
        ),
      );
      item.append(foot);
    }

    parent.append(item);
  };

  const renderXrefInspector = (
    node: XrefGraphNode | undefined,
    graph: XrefGraph,
    data: ActiveSourceData,
  ) => {
    inspector.innerHTML = "";
    if (state.sharedPackLoading) {
      inspector.append(
        el("h2", "gp-inspector-title", `Loading ${state.sharedPackLoading}…`),
        el("p", "gp-muted-note", "Fetching this shared study pack from Interleaf’s Open .leaf Library."),
      );
      return;
    }
    if (state.sharedPackError) {
      inspector.append(
        el("h2", "gp-inspector-title", "Library pack unavailable"),
        el("p", "gp-muted-note", state.sharedPackError),
      );
      return;
    }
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

    const openLayerName = data.layer?.name ?? (data.isEphemeralShared ? data.filename : null);

    const focusGraphRef = (canonicalRef: string): boolean => {
      const targetId = refToNodeId(canonicalRef);
      if (graph.nodeById.has(targetId)) {
        state.selectedNodeId = targetId;
        state.showAllNotesForNode = null;
        state.showAllEdgesKey = null;
        if (state.hopScope !== "all") {
          state.budgetCenterNodeId = targetId;
          renderAll();
        } else {
          syncSelectionClassesInSvg();
          renderInspectorAndFooter();
        }
        return true;
      }

      // Target exists in the current parsed doc (outside the 64-node budget or active chapter): re-center cleanly!
      if (graph.allDocRefs.has(canonicalRef)) {
        const targetBook = refBookCode(canonicalRef);
        if (state.chapterScope && !canonicalRef.startsWith(`${state.chapterScope}.`) && canonicalRef !== state.chapterScope) {
          state.chapterScope = null;
          state.userClearedBookChapter = true;
        }
        if (state.bookScope && state.bookScope !== targetBook) {
          state.bookScope = null;
        }
        state.chainName = null;
        state.selectedNodeId = targetId;
        state.budgetCenterNodeId = targetId;
        state.showAllNotesForNode = null;
        state.showAllEdgesKey = null;
        renderAll();
        return true;
      }

      // Target lives in another book of a Rust-indexed >2.2 MB library file: switch book slice smoothly!
      if (data.isLargeIndexed) {
        const idx = getScopeIndexForLargeSource(data.source);
        const parsed = parseRef(canonicalRef);
        if (parsed && idx.books.some((b) => b.code === parsed.book)) {
          state.bookScope = parsed.book;
          const bInfo = idx.books.find((b) => b.code === parsed.book);
          state.chapterScope =
            parsed.chapter !== null && bInfo && bInfo.blocks > LARGE_BOOK_AUTO_CHAPTER_BLOCKS
              ? `${parsed.book}.${parsed.chapter}`
              : null;
          state.userClearedBookChapter = !state.chapterScope;
          state.selectedNodeId = targetId;
          state.budgetCenterNodeId = targetId;
          state.showAllNotesForNode = null;
          state.showAllEdgesKey = null;
          renderAll();
          return true;
        }
      }

      return false;
    };

    // Tier 1: Passage Header (quiet, authoritative, unboxed)
    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    const firstSourceActor =
      node.provenance === "source"
        ? (node.notes[0]?.blame.actorId ??
            node.marks[0]?.blame.actorId ??
            node.allOutgoing[0]?.blame.actorId ??
            node.allIncoming[0]?.blame.actorId ??
            null)
        : null;
    const provLabel =
      node.provenance === "ai"
        ? "proposed AI"
        : node.provenance === "verified"
          ? "verified"
          : node.provenance === "source" && firstSourceActor
            ? formatSourceActorLabel(firstSourceActor, state.libraryCatalog)
            : node.provenance;
    const provEl = el("span", `gp-prov-inline is-${node.provenance}`);
    if (node.provenance !== "source") {
      provEl.append(el("span", `gp-dot gp-dot-${node.provenance}`));
    }
    provEl.append(document.createTextNode(provLabel));
    kicker.append(el("span", undefined, `${node.ref} · ${node.testament}`), provEl);

    const actions = el("div", "gp-quiet-actions");
    const openLink = el("a", "gp-action-link");
    openLink.append(document.createTextNode("Reader"), svgIcon("M5 11L11 5M6 5h5v5", 11));
    const baseHref = readerHrefForRef(node.ref);
    openLink.href = openLayerName ? `${baseHref}&openLayer=${encodeURIComponent(openLayerName)}` : baseHref;
    openLink.onclick = (e) => {
      patchWorkspace({ currentChapter: node.chapterRef });
      if (data.isEphemeralShared) {
        e.preventDefault();
        void persistEphemeralPackToSpaces(true).then((savedName) => {
          const href = savedName ? `${baseHref}&openLayer=${encodeURIComponent(savedName)}` : baseHref;
          window.location.href = href;
        });
      }
    };
    actions.append(openLink);

    if (!graph.isAnnotatedFallback) {
      actions.append(
        btn(
          `gp-action-btn${state.hopScope === "1" ? " is-active" : ""}`,
          state.hopScope === "1" ? "Show scope" : "1-hop",
          () => {
            state.budgetCenterNodeId = node.nodeId;
            state.hopScope = state.hopScope === "1" ? "all" : "1";
            renderAll();
          },
        ),
        btn(
          `gp-action-btn${state.hopScope === "2" ? " is-active" : ""}`,
          state.hopScope === "2" ? "Show scope" : "2-hop",
          () => {
            state.budgetCenterNodeId = node.nodeId;
            state.hopScope = state.hopScope === "2" ? "all" : "2";
            renderAll();
          },
        ),
      );
      if (graph.truncated && graph.budgetAnchorNodeId !== node.nodeId) {
        actions.append(
          btn("gp-action-btn", "Center here", () => {
            state.budgetCenterNodeId = node.nodeId;
            renderAll();
          }),
        );
      }
    }
    head.append(kicker, el("h2", "gp-inspector-title", node.label), actions);
    inspector.append(head);

    // Tier 2: Expand/collapsible Scripture disclosure with inline highlights
    const verses = lookupPassageVerses(node.ref, state.translation, 4);
    if (verses.length === 0) ensureScriptureBookLoaded(node.book);
    const allTags = [...new Set([...node.marks.flatMap((m) => m.tags), ...node.notes.flatMap((n) => n.tags)])];
    appendCollapsibleScripture(inspector, {
      refLabel: node.label,
      verses,
      marks: node.marks,
      tags: allTags,
      translation: state.translation,
      defaultExpanded: verses.length <= 2 && node.notes.length <= 2,
      loadingText: `Loading verse text for ${node.label} (${state.translation})…`,
    });

    // Tier 3: Notes (clean separated editorial items with smooth line-clamping)
    if (node.notes.length > 0) {
      const sec = el("div", "gp-tier");
      const open = appendCollapsibleTierHeader(
        sec,
        node.notes.length > 1 ? `Notes · ${node.notes.length}` : "Notes",
        "xref:notes",
      );
      if (open) {
        const stack = el("div", "gp-notes-stack");
        const showAll = state.showAllNotesForNode === node.nodeId;
        const visibleNotes = showAll ? node.notes : node.notes.slice(0, 4);

        for (const n of visibleNotes) {
          const isAi = classifyBlame(n.blame) === "ai";
          const isAiOrigin = n.blame.actorKind === "ai";
          const aiPill = isAiOrigin
            ? {
                text: n.blame.verifiedBy
                  ? `${formatActorDisplay(n.blame.by)} · verified`
                  : `${formatActorDisplay(n.blame.by)} · proposed`,
                verified: Boolean(n.blame.verifiedBy),
              }
            : null;
          const authorLabel =
            n.blame.actorKind === "source"
              ? formatSourceActorLabel(n.blame.actorId, state.libraryCatalog)
              : formatActorDisplay(n.blame.by);
          const redundantSource =
            !aiPill &&
            n.blame.actorKind === "source" &&
            !state.overlayPersonal &&
            authorLabel === data.label;
          appendEditorialNoteItem(stack, {
            id: n.id,
            text: n.text,
            refBadge: n.ref !== node.ref ? humanRefLabel(n.ref) : null,
            authorLabel: redundantSource ? "" : authorLabel,
            aiPill,
            isAiBar: isAi,
            onGraphRefClick: focusGraphRef,
            openLayerName,
          });
        }
        sec.append(stack);

        if (!showAll && node.notes.length > 4) {
          sec.append(
            btn(
              "gp-spaces-more-btn",
              `Show all ${node.notes.length} notes`,
              () => {
                state.showAllNotesForNode = node.nodeId;
                renderInspectorAndFooter();
              },
            ),
          );
        }
      }
      inspector.append(sec);
    }

    // Tier 4: Chains (collapsible quiet inline trail + 1-click Isolate chain)
    if (node.chains.length > 0) {
      const sec = el("div", "gp-tier");
      const open = appendCollapsibleTierHeader(
        sec,
        node.chains.length > 1 ? `Chains · ${node.chains.length}` : "Chains",
        "xref:chains",
      );
      if (open) {
        for (const ch of node.chains.slice(0, 12)) {
          const block = el("div", "gp-chain-block");
          const headRow = el("div", "gp-chain-head");
          const isIsolated = state.chainName === ch.name;
          const chainActor =
            ch.blame.actorKind === "source"
              ? formatSourceActorLabel(ch.blame.actorId, state.libraryCatalog)
              : formatActorDisplay(ch.blame.by);
          const rightMeta = el("span", "gp-chain-head-right");
          rightMeta.append(
            el("span", "gp-link-meta", ch.rel && ch.rel !== "see" ? `${ch.rel} · ${chainActor}` : chainActor),
            btn(
              `gp-inline-toggle${isIsolated ? " is-active" : ""}`,
              isIsolated ? "Clear" : "Isolate",
              () => {
                state.chainName = isIsolated ? null : ch.name;
                state.hopScope = "all";
                renderAll();
              },
              isIsolated ? "Show all chains" : `Isolate "${ch.name}" on graph`,
            ),
          );
          headRow.append(el("span", "gp-chain-name", ch.name), rightMeta);

          const stops = el("div", "gp-chain-stops");
          ch.refs.forEach((r, idx) => {
            if (idx > 0) stops.append(el("span", "gp-link-meta", "→"));
            stops.append(
              btn(
                `gp-ref-chip${r === node.ref ? " is-current" : ""}`,
                humanRefLabel(r),
                () => {
                  focusGraphRef(r);
                },
                r,
              ),
            );
          });
          block.append(headRow, stops);
          sec.append(block);
        }
      }
      inspector.append(sec);
    }

    // Tier 5: Connected Passages (collapsible index)
    const renderEdges = (title: string, edges: readonly XrefGraphEdge[], isOutgoing: boolean) => {
      if (edges.length === 0) return;
      const unique: XrefGraphEdge[] = [];
      const seenKey = new Set<string>();
      for (const e of edges) {
        const otherRef = isOutgoing
          ? e.fromRef === node.ref
            ? e.toRef
            : e.fromRef
          : e.toRef === node.ref
            ? e.fromRef
            : e.toRef;
        const k = `${otherRef}|${e.kind}|${e.rel}`;
        if (seenKey.has(k)) continue;
        seenKey.add(k);
        unique.push(e);
      }

      const sec = el("div", "gp-tier");
      const open = appendCollapsibleTierHeader(sec, `${title} · ${unique.length}`, `xref:${title}`);
      if (!open) {
        inspector.append(sec);
        return;
      }
      const list = el("div", "gp-edge-index");
      const expandKey = `${node.nodeId}:${title}`;
      const showAll = state.showAllEdgesKey === expandKey;
      const visible = showAll ? unique : unique.slice(0, EDGES_INITIAL_VISIBLE);

      for (const e of visible) {
        const otherRef = isOutgoing
          ? e.fromRef === node.ref
            ? e.toRef
            : e.fromRef
          : e.toRef === node.ref
            ? e.fromRef
            : e.toRef;
        const arrow = e.bidirectional ? "↔" : isOutgoing ? "→" : "←";
        const prov = classifyBlame(e.blame);
        const inView = graph.nodeByRef.has(otherRef);
        const row = el("button", `gp-edge-row${!inView ? " is-offstage" : ""}`);
        row.type = "button";
        const edgeActor =
          e.blame.actorKind === "source"
            ? formatSourceActorLabel(e.blame.actorId, state.libraryCatalog)
            : formatActorDisplay(e.blame.by);
        row.title = `${e.rel && e.rel !== "see" ? `${e.rel} · ` : ""}${edgeActor}${!inView ? " · click to center" : ""}`;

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

      if (!showAll && unique.length > EDGES_INITIAL_VISIBLE) {
        sec.append(
          btn("gp-spaces-more-btn", `Show all ${unique.length}`, () => {
            state.showAllEdgesKey = expandKey;
            renderInspectorAndFooter();
          }),
        );
      }
      inspector.append(sec);
    };

    renderEdges("Outgoing", node.allOutgoing, true);
    renderEdges("Incoming", node.allIncoming, false);
  };

  const renderHistoryInspector = (commit: HistoryCommitNode | undefined, data: ActiveSourceData) => {
    inspector.innerHTML = "";
    if (!commit) {
      inspector.append(
        el("h2", "gp-inspector-title", "No snapshot selected"),
        el(
          "p",
          "gp-muted-note",
          "Click any commit node in the gitGraph to inspect its .leaf diff and artifact deltas.",
        ),
      );
      return;
    }

    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    const badgeText = commit.isWorking ? "working tree" : commit.isHead ? "HEAD" : `snapshot ${commit.index + 1}`;
    const badgeCls = commit.isHead
      ? "gp-prov-badge is-verified"
      : commit.isWorking
        ? "gp-prov-badge is-human"
        : "gp-prov-badge";
    kicker.append(
      el("span", undefined, `${commit.commitId} · ${formatCommitTime(commit.timestampSec)}`),
      el("span", badgeCls, badgeText),
    );
    head.append(kicker, el("h2", "gp-inspector-title", commit.message));

    if (data.isWorkspace && !commit.isHead && !commit.isWorking) {
      const actions = el("div", "gp-actions-row");
      actions.append(
        btn("gp-primary-btn", "Restore snapshot to Workspace", () => {
          patchWorkspace({ source: commit.source, layers: commit.layers });
          showToast(`Restored "${commit.message}" to workspace`);
          renderAll();
        }),
      );
      head.append(actions);
    }
    inspector.append(head);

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
      for (const r of commit.delta.changedRefs.slice(0, 40)) {
        chips.append(
          btn(
            "gp-ref-chip",
            humanRefLabel(r),
            () => {
              state.tab = "xrefs";
              state.selectedNodeId = refToNodeId(r);
              renderAll();
            },
            `${r} — inspect in Cross-References view`,
          ),
        );
      }
      refSec.append(chips);
      inspector.append(refSec);
    }

    const diffSec = el("div", "gp-tier");
    const isVeryLarge = commit.source.length > LARGE_GRAPH_SOURCE_BYTES;
    const diffHead = el("div", "gp-inspector-kicker");
    diffHead.append(
      el(
        "h3",
        "gp-section-title",
        isVeryLarge
          ? `Large .leaf Reference (${formatLibraryBytes(commit.source.length)})`
          : state.showFullSnapshot
            ? `Full .leaf Snapshot (${commit.stats.lines} lines)`
            : `Diff vs Parent (+${commit.delta.addedLines} / −${commit.delta.removedLines})`,
      ),
      !isVeryLarge
        ? btn("gp-pill-btn", state.showFullSnapshot ? "Show diff" : "Full .leaf", () => {
            state.showFullSnapshot = !state.showFullSnapshot;
            renderInspectorAndFooter();
          })
        : el("span", "gp-link-meta", "Excerpt"),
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
          const span = el(
            "span",
            `${seg.tokenKind !== "plain" ? `tok-${seg.tokenKind}` : ""}${seg.changed ? " leaf-diff-inline" : ""}`.trim(),
          );
          appendTextWithAtRefs(span, seg.text);
          code.append(span);
        }
      }
      row.append(code);
      diffBox.append(row);
    };

    const diffBox = el("div", "leaf-diff-box");
    if (isVeryLarge) {
      const previewLines = commit.source.slice(0, 12_000).replace(/\r\n/g, "\n").split("\n").slice(0, 80);
      previewLines.forEach((line, idx) => {
        appendDiffRow(diffBox, { kind: "context", text: line, oldLine: idx + 1, newLine: idx + 1 });
      });
    } else if (state.showFullSnapshot) {
      const allLines = commit.source.replace(/\r\n/g, "\n").split("\n");
      allLines.slice(0, 400).forEach((line, idx) => {
        appendDiffRow(diffBox, { kind: "context", text: line, oldLine: idx + 1, newLine: idx + 1 });
      });
      if (allLines.length > 400) {
        diffBox.append(
          el("div", "leaf-diff-empty", `Showing first 400 of ${allLines.length.toLocaleString()} lines.`),
        );
      }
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

  const renderAtlasInspector = (data: ActiveSourceData) => {
    inspector.innerHTML = "";
    if (state.sharedPackLoading) {
      inspector.append(
        el("h2", "gp-inspector-title", `Loading ${state.sharedPackLoading}…`),
        el("p", "gp-muted-note", "Fetching pre-built whole-work Atlas from Interleaf’s Open .leaf Library."),
      );
      return;
    }
    if (state.sharedPackError) {
      inspector.append(
        el("h2", "gp-inspector-title", "Library pack unavailable"),
        el("p", "gp-muted-note", state.sharedPackError),
      );
      return;
    }

    const atlas = getAtlasForSource(data);
    const prepared = getPreparedAtlas(data);
    const selected = state.atlasSelectedId ? prepared.nodeById.get(state.atlasSelectedId) : undefined;
    const openLayerName = data.layer?.name ?? (data.isEphemeralShared ? data.filename : null);

    const selectAtlasNode = (nodeId: string, center = true) => {
      state.atlasSelectedId = nodeId;
      state.showAllNotesForNode = null;
      state.showAllEdgesKey = null;
      atlasController.setSelectedId(nodeId);
      if (center) atlasController.centerOnNode(nodeId);
      renderInspectorAndFooter();
    };

    if (!selected) {
      // Quiet whole-work overview: title + single-line summary + bounded Hotspots + Chains
      const head = el("div", "gp-inspector-head");
      const summaryParts = [formatCount(atlas.stats.books, "book", "books")];
      if (atlas.stats.totalLinks > 0) summaryParts.push(formatCount(atlas.stats.totalLinks, "link", "links"));
      if (atlas.stats.notes > 0) summaryParts.push(formatCount(atlas.stats.notes, "note", "notes"));
      else if (atlas.stats.chapters > 0) summaryParts.push(formatCount(atlas.stats.chapters, "chapter", "chapters"));
      head.append(
        el("h2", "gp-inspector-title", data.label),
        el("p", "gp-inspector-sub", summaryParts.join(" · ")),
      );
      inspector.append(head);

      // Hotspots ranked list (bounded to 8 quiet rows initially to let the canvas breathe)
      if (prepared.rankedIndices.length > 0) {
        const sec = el("div", "gp-tier");
        const open = appendCollapsibleTierHeader(sec, "Hotspots", "atlas:hotspots");
        if (open) {
          const list = el("div", "gp-edge-index");
          const limit = state.showAllOverviewHotspots ? 24 : 8;
          for (const idx of prepared.rankedIndices.slice(0, limit)) {
            const nd = prepared.nodes[idx];
            const row = el("button", "gp-edge-row");
            row.type = "button";
            const left = el("span", "gp-edge-left");
            left.append(makeTestamentTick(nd.testament), el("span", "gp-edge-ref", nd.label));
            const right = el("span", "gp-edge-right");
            const totalDeg = nd.inDeg + nd.outDeg;
            const badgeParts: string[] = [];
            if (totalDeg > 0) badgeParts.push(formatCount(totalDeg, "link", "links"));
            if (nd.notes > 0) badgeParts.push(formatCount(nd.notes, "note", "notes"));
            right.append(
              el(
                "span",
                "gp-atlas-weight",
                badgeParts.join(" · ") || formatCount(nd.marks, "mark", "marks"),
              ),
            );
            row.append(left, right);
            row.onclick = () => selectAtlasNode(nd.id, true);
            list.append(row);
          }
          sec.append(list);
          if (prepared.rankedIndices.length > 8) {
            sec.append(
              btn(
                "gp-spaces-more-btn",
                state.showAllOverviewHotspots
                  ? "Show fewer"
                  : `Show more (${Math.min(24, prepared.rankedIndices.length)})`,
                () => {
                  state.showAllOverviewHotspots = !state.showAllOverviewHotspots;
                  renderInspectorAndFooter();
                },
              ),
            );
          }
        }
        inspector.append(sec);
      }

      // Doctrinal chains (e.g. Westminster Confession, Heidelberg Catechism)
      if (atlas.chains.length > 0) {
        const sec = el("div", "gp-tier");
        const open = appendCollapsibleTierHeader(sec, `Chains · ${atlas.chains.length}`, "atlas:chains");
        if (open) {
          const list = el("div", "gp-edge-index");
          const limit = state.showAllOverviewChains ? 24 : 8;
          for (const ch of atlas.chains.slice(0, limit)) {
            const row = el("button", "gp-edge-row");
            row.type = "button";
            const left = el("span", "gp-edge-left");
            left.append(el("span", "gp-edge-ref", ch.name));
            const right = el("span", "gp-edge-right");
            right.append(el("span", "gp-atlas-weight", formatCount(ch.count, "stop", "stops")));
            row.append(left, right);
            row.onclick = () => switchToDiagramFromAtlas({ chainName: ch.name });
            list.append(row);
          }
          sec.append(list);
          if (atlas.chains.length > 8) {
            sec.append(
              btn(
                "gp-spaces-more-btn",
                state.showAllOverviewChains
                  ? "Show fewer"
                  : `Show more (${Math.min(24, atlas.chains.length)})`,
                () => {
                  state.showAllOverviewChains = !state.showAllOverviewChains;
                  renderInspectorAndFooter();
                },
              ),
            );
          }
        }
        inspector.append(sec);
      }
      return;
    }

    // Selected Atlas node inspector
    const head = el("div", "gp-inspector-head");
    const kicker = el("div", "gp-inspector-kicker");
    kicker.append(
      el("span", undefined, `${selected.id} · ${selected.testament}`),
      el("span", "gp-prov-inline", data.label),
    );

    const targetRefForReader = selected.topChild ?? (selected.id.includes(".") ? selected.id : `${selected.book}.1`);
    const actions = el("div", "gp-quiet-actions");
    const openLink = el("a", "gp-action-link");
    openLink.append(document.createTextNode("Reader"), svgIcon("M5 11L11 5M6 5h5v5", 11));
    const baseHref = readerHrefForRef(targetRefForReader);
    openLink.href = openLayerName ? `${baseHref}&openLayer=${encodeURIComponent(openLayerName)}` : baseHref;
    openLink.onclick = (e) => {
      if (selected.chapterRef) patchWorkspace({ currentChapter: selected.chapterRef });
      if (data.isEphemeralShared) {
        e.preventDefault();
        void persistEphemeralPackToSpaces(true).then((savedName) => {
          const href = savedName ? `${baseHref}&openLayer=${encodeURIComponent(savedName)}` : baseHref;
          window.location.href = href;
        });
      }
    };
    const clearSelBtn = el("button", "gp-icon-btn");
    clearSelBtn.type = "button";
    clearSelBtn.title = "Back to overview";
    clearSelBtn.setAttribute("aria-label", "Back to overview");
    clearSelBtn.append(svgIcon("M4 4l8 8M12 4l-8 8", 12));
    clearSelBtn.onclick = () => {
      state.atlasSelectedId = null;
      atlasController.setSelectedId(null);
      renderInspectorAndFooter();
    };
    actions.append(
      openLink,
      btn("gp-action-btn", "Diagram", () => {
        switchToDiagramFromAtlas({
          bookCode: selected.book,
          chapterRef: selected.chapterRef,
          ref: selected.topChild ?? (selected.id.includes(".") ? selected.id : null),
        });
      }),
      clearSelBtn,
    );

    const nodeSummary: string[] = [];
    if (selected.inDeg > 0) nodeSummary.push(`${selected.inDeg.toLocaleString()} in`);
    if (selected.outDeg > 0) nodeSummary.push(`${selected.outDeg.toLocaleString()} out`);
    if (selected.marks > 0) nodeSummary.push(formatCount(selected.marks, "mark", "marks"));

    head.append(
      kicker,
      el("h2", "gp-inspector-title", selected.label),
      ...(nodeSummary.length > 0 ? [el("p", "gp-inspector-sub", nodeSummary.join(" · "))] : []),
      actions,
    );
    inspector.append(head);

    // Expand/collapsible Scripture disclosure (defaults collapsed in Atlas so Notes & Connections breathe)
    const scriptureRef =
      prepared.granularity === "passages"
        ? selected.id
        : (selected.topChild ?? (selected.chapterRef ? `${selected.chapterRef}.1` : `${selected.book}.1.1`));
    const verses = lookupPassageVerses(scriptureRef, state.translation, 4);
    if (verses.length === 0) ensureScriptureBookLoaded(selected.book);
    appendCollapsibleScripture(inspector, {
      refLabel: humanRefLabel(scriptureRef),
      verses,
      translation: state.translation,
      defaultExpanded: false,
      loadingText: `Loading ${humanRefLabel(scriptureRef)} (${state.translation})…`,
    });

    // Live Notes (collapsible tier + clearly separated clamped note items)
    if (selected.notes > 0) {
      const notesSrc = ensureAtlasNotesSource(data, selected.book);
      const sec = el("div", "gp-tier");
      let matchingNotes: Extract<ParsedDocument["artifacts"][number], { kind: "note" }>[] | null = null;
      if (notesSrc !== null) {
        const scopeKind =
          prepared.granularity === "books" && selected.chapterRef
            ? "chapter"
            : selected.chapterRef
              ? "chapter"
              : "book";
        const scopeRef = selected.chapterRef ?? selected.book;
        const sliced =
          notesSrc.length > 180_000
            ? extractScopedLeafDocument(notesSrc, scopeKind, scopeRef, false)
            : notesSrc;
        const parsedSlice = parseDocument(sliced);
        const targetPrefix = prepared.granularity === "passages" ? selected.id : scopeRef;
        matchingNotes = parsedSlice.artifacts.filter(
          (a): a is Extract<ParsedDocument["artifacts"][number], { kind: "note" }> =>
            a.kind === "note" &&
            (a.ref === targetPrefix ||
              a.ref.startsWith(`${targetPrefix}.`) ||
              (prepared.granularity === "passages" && a.ref.startsWith(`${selected.chapterRef}.`))),
        );
      }
      const headerCount = matchingNotes && matchingNotes.length > 0 ? matchingNotes.length : selected.notes;
      const open = appendCollapsibleTierHeader(
        sec,
        `Notes · ${headerCount.toLocaleString()}`,
        "atlas:notes",
      );
      if (open) {
        if (notesSrc === null || matchingNotes === null) {
          sec.append(
            el("p", "gp-muted-note", `Loading ${bookDisplayName(selected.book)} notes…`),
          );
        } else {
          const showAll = state.showAllNotesForNode === selected.id;
          const visibleNotes = showAll ? matchingNotes : matchingNotes.slice(0, 3);
          if (visibleNotes.length === 0) {
            sec.append(
              el("p", "gp-muted-note", `Open Diagram to browse notes in ${selected.label}.`),
            );
          } else {
            const stack = el("div", "gp-notes-stack");
            for (const n of visibleNotes) {
              const refBadge = n.ref !== selected.id ? humanRefLabel(n.ref) : null;
              appendEditorialNoteItem(stack, {
                id: n.id,
                text: n.text,
                refBadge,
                authorLabel: refBadge ? "" : data.label,
                onGraphRefClick: (refStr) => {
                  const parsed = parseRef(refStr);
                  if (!parsed) return false;
                  const candIds = [
                    parsed.canonical,
                    parsed.chapter !== null ? `${parsed.book}.${parsed.chapter}` : parsed.book,
                    parsed.book,
                  ];
                  for (const cid of candIds) {
                    if (prepared.nodeById.has(cid)) {
                      selectAtlasNode(cid, true);
                      return true;
                    }
                  }
                  return false;
                },
                openLayerName,
              });
            }
            sec.append(stack);
            if (!showAll && matchingNotes.length > 3) {
              sec.append(
                btn("gp-spaces-more-btn", `Show all ${matchingNotes.length} notes`, () => {
                  state.showAllNotesForNode = selected.id;
                  renderInspectorAndFooter();
                }),
              );
            }
          }
        }
      }
      inspector.append(sec);
    }

    // Connected Passages / Chapters / Books sorted by link weight (collapsible tiers)
    const renderAtlasEdges = (
      title: string,
      items: readonly { readonly other: AtlasRenderNode; readonly weight: number }[],
    ) => {
      if (items.length === 0) return;
      const sec = el("div", "gp-tier");
      const open = appendCollapsibleTierHeader(sec, `${title} · ${items.length}`, `atlas:${title}`);
      if (!open) {
        inspector.append(sec);
        return;
      }
      const list = el("div", "gp-edge-index");
      const expandKey = `atlas:${selected.id}:${title}`;
      const showAll = state.showAllEdgesKey === expandKey;
      const visible = showAll ? items : items.slice(0, 10);
      for (const item of visible) {
        const row = el("button", "gp-edge-row");
        row.type = "button";
        const left = el("span", "gp-edge-left");
        left.append(makeTestamentTick(item.other.testament), el("span", "gp-edge-ref", item.other.label));
        const right = el("span", "gp-edge-right");
        if (item.weight > 1) {
          right.append(el("span", "gp-atlas-weight", `×${item.weight}`));
        }
        row.append(left, right);
        row.onclick = () => selectAtlasNode(item.other.id, true);
        list.append(row);
      }
      sec.append(list);
      if (!showAll && items.length > 10) {
        sec.append(
          btn("gp-spaces-more-btn", `Show all ${items.length}`, () => {
            state.showAllEdgesKey = expandKey;
            renderInspectorAndFooter();
          }),
        );
      }
      inspector.append(sec);
    };

    renderAtlasEdges(
      "Outgoing",
      prepared.outEdges[selected.idx].map((e) => ({ other: prepared.nodes[e.to], weight: e.weight })),
    );
    renderAtlasEdges(
      "Incoming",
      prepared.inEdges[selected.idx].map((e) => ({ other: prepared.nodes[e.from], weight: e.weight })),
    );
  };

  const renderInspectorAndFooter = () => {
    const data = getActiveSourceData();
    ensureValidSelection(data);
    renderScopeNotice(data);
    renderFooterAndDrawer(data);
    if (state.tab === "xrefs") {
      if (state.viewMode === "atlas") {
        renderAtlasInspector(data);
      } else {
        const g = getXrefGraph(data);
        renderXrefInspector(state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined, g, data);
      }
    } else {
      const h = getHistoryGraph(data);
      renderHistoryInspector(state.selectedCommitId ? h.commitById.get(state.selectedCommitId) : undefined, data);
    }
    syncBrowserUrl(data);
  };

  /** Updates graph + inspector without tearing down toolbar focus (for smooth live filter typing). */
  const renderGraphAndInspectorOnly = () => {
    const data = getActiveSourceData();
    ensureValidSelection(data);
    renderScopeNotice(data);
    renderGraphSvg(data);
    renderFooterAndDrawer(data);
    if (state.tab === "xrefs") {
      if (state.viewMode === "atlas") {
        renderAtlasInspector(data);
      } else {
        const g = getXrefGraph(data);
        renderXrefInspector(state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined, g, data);
      }
    }
    syncBrowserUrl(data);
  };

  const renderAll = () => {
    const data = getActiveSourceData();
    ensureValidSelection(data);
    renderTopbar();
    renderSpacesSheet();
    renderToolbar(data);
    renderScopeNotice(data);
    renderGraphSvg(data);
    renderFooterAndDrawer(data);
    if (state.tab === "xrefs") {
      if (state.viewMode === "atlas") {
        renderAtlasInspector(data);
      } else {
        const g = getXrefGraph(data);
        renderXrefInspector(state.selectedNodeId ? g.nodeById.get(state.selectedNodeId) : undefined, g, data);
      }
    } else {
      const h = getHistoryGraph(data);
      renderHistoryInspector(state.selectedCommitId ? h.commitById.get(state.selectedCommitId) : undefined, data);
    }
    syncBrowserUrl(data);
  };

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.spacesOpen) {
      state.spacesOpen = false;
      renderSpacesSheet();
      renderTopbar();
    } else if (state.showMermaidDrawer) {
      state.showMermaidDrawer = false;
      renderInspectorAndFooter();
    } else if (isAtlasActive() && state.atlasSelectedId) {
      state.atlasSelectedId = null;
      atlasController.setSelectedId(null);
      renderInspectorAndFooter();
    } else if (state.tab === "xrefs" && state.chainName) {
      state.chainName = null;
      renderAll();
    } else if (state.tab === "xrefs" && state.hopScope !== "all") {
      state.hopScope = "all";
      renderAll();
    }
  });

  renderAll();

  if (state.pendingPackId) {
    ensureLibraryCatalogLoaded();
  }

  // Hydrate full IndexedDB vault (complete study + all imported library spaces >100 KB + commits)
  void loadIdbVault().then((vault) => {
    if (!vault) return;
    let shouldRender = false;
    if (vault.workspace) {
      const fullCommits =
        vault.commits.length > 0
          ? vault.commits
          : (vault.workspace.commits ?? state.savedWorkspace?.commits ?? []);
      const hydratedLayers = vault.workspace.layers ?? state.savedWorkspace?.layers ?? [];
      state.savedWorkspace = {
        ...state.savedWorkspace,
        ...vault.workspace,
        layers: hydratedLayers,
        commits: fullCommits,
      };

      if (!state.preferredChapter && vault.workspace.currentChapter) {
        state.preferredChapter = vault.workspace.currentChapter;
      }

      if (state.pendingLayerName) {
        const matched = hydratedLayers.find(
          (l) => sanitizeLayerFilename(l.name) === state.pendingLayerName,
        );
        if (matched) {
          state.sourceId = layerSourceId(matched.name);
          state.pendingLayerName = null;
          if (!parsedUrl.viewMode && !state.chapterScope && !state.chainName && matched.source.length > LARGE_GRAPH_SOURCE_BYTES) {
            state.viewMode = "atlas";
          }
          state.selectedNodeId = parsedUrlRef ? refToNodeId(parsedUrlRef.canonical) : null;
          state.selectedCommitId = null;
          shouldRender = true;
        }
      } else if (!matchedPreset && !urlLayerNorm && !urlPackId && !state.ephemeralPack) {
        const enabledLayer = hydratedLayers.find((l) => l.enabled);
        if (enabledLayer && state.sourceId !== layerSourceId(enabledLayer.name)) {
          state.sourceId = layerSourceId(enabledLayer.name);
          if (!parsedUrl.viewMode && !state.chapterScope && !state.chainName && enabledLayer.source.length > LARGE_GRAPH_SOURCE_BYTES) {
            state.viewMode = "atlas";
          }
          state.selectedNodeId = parsedUrlRef ? refToNodeId(parsedUrlRef.canonical) : null;
          state.selectedCommitId = null;
          shouldRender = true;
        } else if (!enabledLayer && vault.workspace.source?.trim() && state.sourceId !== "workspace") {
          state.sourceId = "workspace";
          state.selectedNodeId = parsedUrlRef ? refToNodeId(parsedUrlRef.canonical) : null;
          state.selectedCommitId = null;
          shouldRender = true;
        }
      }

      if (hydratedLayers.length > 0 && !state.libraryCatalog) {
        // Warm catalog metadata quietly so imported library spaces display their canonical titles & categories
        ensureLibraryCatalogLoaded();
      }

      if (vault.workspace.theme && vault.workspace.theme !== state.theme) {
        state.theme = vault.workspace.theme;
        shell.className = `gp-shell theme-${state.theme}`;
        atlasController.setTheme(state.theme);
        shouldRender = true;
      }
      if (vault.workspace.translation && vault.workspace.translation !== state.translation) {
        state.translation = vault.workspace.translation;
        shouldRender = true;
      }
      if (hydratedLayers.length > 0 || vault.workspace.source?.trim()) {
        shouldRender = true;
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
