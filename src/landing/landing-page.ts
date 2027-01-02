import { autocompletePassage, findAnyPassage } from "grab-bcv";
import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { exportToMarkdown } from "../core/exporters";
import { tokenizeScript } from "../core/highlight";
import { importToLeaf, normalizeExternalRef } from "../core/importers";
import {
  insertIntoRefBlock,
  parseDocument,
  verifyLineInSource,
  type Artifact,
  type ChainDef,
  type ParsedDocument,
} from "../core/parser";
import { evaluateQuery, type QueryResult, type QueryResultItem } from "../core/query";
import { mergeLeafForSync } from "../core/sync-merge";
import { findPhraseSpan, initInterleafWasm, isWasmReady } from "../core/wasm-bridge";
import { hasSemanticLeafChanges, normalizeTag } from "../core/workspace";
import { extractLeafFromContainer } from "../engrave/png-meta";
import { saveSeparateLeafLayerToIdb } from "../storage";
import {
  completeYouVersionImport,
  fetchYouVersionConfig,
  formatYouVersionImportJson,
  inspectYouVersionOAuthCallback,
  startYouVersionOAuthImport,
  stripYouVersionCallbackParams,
  summarizeYouVersionImport,
  type YouVersionServerConfig,
} from "../core/youversion-import";
import {
  buildAnatomyEditorHtml,
  buildAnatomyListHtml,
  buildDecadeRailHtml,
  buildImportTabsHtml,
  buildSdkTabsHtml,
  buildVerseStageHtml,
  buildWorkbenchFooterHtml,
  escapeHtml,
  formatRichNoteText,
  renderArrowUpIconSvg,
  renderArrowUpRightIconSvg,
  renderCheckIconSvg,
  renderChevronSvg,
  renderCloseIconSvg,
  renderCopyIconSvg,
  renderDownloadIconSvg,
  renderHighlightedProvenanceLine,
  renderHighlightedQueryHtml,
  renderHighlightedScriptHtml,
  renderHighlightedSdkCode,
  renderHighlightedTokens,
  renderInlineArrowSvg,
  renderLandingShellHtml,
  renderResetIconSvg,
  renderResultDetailHtml,
  renderResultSummaryHtml,
} from "./landing-markup";
import {
  DECADE_FOLDS,
  ILLUSTRATIVE_LEAF_SOURCE,
  IMPORT_SAMPLES,
  SDK_EXAMPLES,
  SYNTAX_ANATOMY,
  VERSE_SNIPPETS,
  type ImportSample,
  type SdkId,
} from "./sample-data";

const LANDING_TITLE = "Interleaf (.leaf) | Digital notes you can pass on";

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatNoteStatement(body: string, tag: string): string {
  const cleanTag = tag.trim().replace(/^#+/, "").replace(/[^A-Za-z0-9_-]/g, "");
  const tagPart = cleanTag ? ` #${cleanTag}` : "";
  const indented = body
    .trim()
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (l.trim() ? `    ${l.trim()}` : ""))
    .join("\n");
  return `  note:${tagPart} [date ${todayIsoDate()}]\n${indented}`;
}

function resolveCanonicalRef(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseRef(trimmed);
  if (parsed) return parsed.canonical;
  const ext = normalizeExternalRef(trimmed);
  return ext?.ref ?? null;
}

export interface LandingMountOptions {
  readonly onOpenReader?: () => void;
  readonly isActive?: () => boolean;
}

export interface LandingHandle {
  readonly pause: () => void;
  readonly resume: () => void;
}

export function mountLandingPage(root: HTMLElement, options: LandingMountOptions = {}): LandingHandle {
  document.title = LANDING_TITLE;
  document.documentElement.classList.remove("theme-ink");

  const withWasm = (fn: () => void): void => {
    if (isWasmReady()) {
      fn();
    } else {
      void initInterleafWasm().then(fn);
    }
  };

  const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const isLandingVisible = () => (options.isActive ? options.isActive() : !root.hidden);

  let demoSource = ILLUSTRATIVE_LEAF_SOURCE;
  let composerOpen = false;
  let composerError: string | null = null;

  let activeFoldIndex = 3; // 04 · 2026
  let autoCycleEnabled = !prefersReducedMotion;
  let autoCycleTimer: number | null = null;

  // Visual query builder state + optional raw QL override
  let qbTarget: "notes" | "marks" | "artifacts" | "chains" | "reads" = "notes";
  let qbScope: string = "ROM";
  let qbAuthor: string = "";
  let qbTag: string = "";
  let qlEditorOpen = false;
  let customQlQuery: string | null = null;

  const composeQueryFromBlocks = (): string => {
    const clauses: string[] = [];
    if (qbScope && qbTarget !== "chains") clauses.push(`ref in ${qbScope}`);
    if (qbAuthor === "ai-unverified") {
      clauses.push("by = ai:* and verified = none");
    } else if (qbAuthor) {
      clauses.push(`by = ${qbAuthor}`);
    }
    if (qbTag && qbTarget !== "reads" && qbTarget !== "chains") {
      clauses.push(`tag = ${qbTag}`);
    }
    return clauses.length > 0 ? `${qbTarget} where ${clauses.join(" and ")}` : qbTarget;
  };

  const applyQueryPresetToBlocks = (raw: string): void => {
    const q = raw.trim();
    if (q.startsWith("marks")) qbTarget = "marks";
    else if (q.startsWith("notes")) qbTarget = "notes";
    else if (q.startsWith("chains")) qbTarget = "chains";
    else if (q.startsWith("reads")) qbTarget = "reads";
    else qbTarget = "artifacts";

    const refMatch = /ref\s+in\s+([A-Z0-9.]+)/i.exec(q);
    qbScope = refMatch ? refMatch[1].toUpperCase() : "";

    if (/by\s*=\s*ai:\*/i.test(q)) {
      qbAuthor = "ai-unverified";
    } else {
      const byMatch = /by\s*=\s*([a-z0-9:._-]+)/i.exec(q);
      qbAuthor = byMatch ? byMatch[1] : "";
    }

    const tagMatch = /tag\s*=\s*(#[A-Za-z0-9_-]+)/i.exec(q);
    qbTag = tagMatch ? tagMatch[1] : "";
  };

  let activeRef = "ROM.8.1-2";
  let activeSourceLine: number | null = 6;
  let expandedResultKey: string | null = null;

  // SDK integration switcher state (#integrate)
  let activeSdkId: SdkId = SDK_EXAMPLES[0].id;
  let activeSdkMode: "export" | "import" = "export";

  // Provenance & syntax anatomy state
  let provDemoVerified = false;
  let activeAnatomyId = SYNTAX_ANATOMY[0].id;
  let anatomyDraftText = SYNTAX_ANATOMY[0].sampleLine;

  // Portability converter state (#portability)
  let activeImportSample: ImportSample = IMPORT_SAMPLES[0];
  let importFilename = activeImportSample.filename;
  let importInputText = activeImportSample.content;
  let exportViewMode: "leaf" | "markdown" = "leaf";
  let importFeedback = "";
  let importFeedbackKind: "info" | "error" = "info";
  let importFeedbackShowWorkbench = false;
  let importFeedbackActionHref: string | null = null;
  let importFeedbackActionLabel: string | null = null;

  let youversionConfig: YouVersionServerConfig = {
    enabled: false,
    appKey: null,
    apiHost: "api.youversion.com",
  };
  let youversionBusy = false;
  let yvMergeTagMode: "none" | "youversion" | "custom" = "none";
  let yvMergeCustomTag = "";
  let youversionReview: {
    readonly kind: "busy" | "ready" | "empty" | "error";
    readonly headline: string;
    readonly details: readonly string[];
    readonly warnings: readonly string[];
    readonly parsedSummary: string | null;
    readonly savedLeafName: string | null;
    readonly hasArtifacts: boolean;
  } | null = null;
  const isLocalLandingHost =
    typeof window !== "undefined" &&
    (window.location.hostname.toLowerCase() === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "[::1]");

  const existingSsr = root.querySelector<HTMLElement>('.il-landing[data-il-ssr="1"]');
  const hydratedFromSsr = existingSsr !== null;
  let container: HTMLElement;
  if (existingSsr) {
    container = existingSsr;
  } else {
    container = document.createElement("div");
    container.className = "il-landing";
    root.innerHTML = "";
    root.appendChild(container);
    container.innerHTML = renderLandingShellHtml();
  }

  const railEl = container.querySelector<HTMLElement>("[data-decade-rail]")!;
  const accountBarEl = container.querySelector<HTMLElement>("[data-account-bar]")!;
  const composerEl = container.querySelector<HTMLFormElement>("[data-note-composer]")!;
  const composeRefEl = container.querySelector<HTMLInputElement>("[data-compose-ref]")!;
  const composeTagEl = container.querySelector<HTMLInputElement>("[data-compose-tag]")!;
  const composeBodyEl = container.querySelector<HTMLInputElement>("[data-compose-body]")!;
  const composerErrorEl = container.querySelector<HTMLElement>("[data-composer-error]")!;
  const qbTargetEl = container.querySelector<HTMLSelectElement>("[data-qb-target]")!;
  const qbScopeEl = container.querySelector<HTMLSelectElement>("[data-qb-scope]")!;
  const qbAuthorEl = container.querySelector<HTMLSelectElement>("[data-qb-author]")!;
  const qbTagEl = container.querySelector<HTMLSelectElement>("[data-qb-tag]")!;
  const qlToggleBtnEl = container.querySelector<HTMLButtonElement>('[data-action="toggle-ql-editor"]')!;
  const qlEditorEl = container.querySelector<HTMLElement>("[data-ql-editor]")!;
  const qlHighlightEl = container.querySelector<HTMLElement>("[data-ql-highlight]")!;
  const qlInputEl = container.querySelector<HTMLInputElement>("[data-ql-input]")!;
  const queryCountEl = container.querySelector<HTMLElement>("[data-query-count]")!;
  const verseStageEl = container.querySelector<HTMLElement>("[data-verse-stage]")!;
  const resultsListEl = container.querySelector<HTMLElement>("[data-results-list]")!;
  const scriptCodeEl = container.querySelector<HTMLElement>("[data-script-code]")!;
  const copyStatusEl = container.querySelector<HTMLElement>("[data-copy-status]")!;

  const sdkTabsEl = container.querySelector<HTMLElement>("[data-sdk-tabs]")!;
  const sdkCodeEl = container.querySelector<HTMLElement>("[data-sdk-code]")!;
  const sdkInstallEl = container.querySelector<HTMLElement>("[data-sdk-install]")!;
  const sdkRuntimeEl = container.querySelector<HTMLElement>("[data-sdk-runtime]")!;
  const sdkCopyBtnEl = container.querySelector<HTMLButtonElement>('[data-action="copy-sdk-snippet"]');

  const provSpecimenEl = container.querySelector<HTMLElement>("[data-prov-specimen]")!;
  const anatomyListEl = container.querySelector<HTMLElement>("[data-anatomy-list]")!;
  const anatomyDetailEl = container.querySelector<HTMLElement>("[data-anatomy-detail]")!;

  const importTabsEl = container.querySelector<HTMLElement>("[data-import-tabs]")!;
  const importFilenameEl = container.querySelector<HTMLElement>("[data-import-filename]")!;
  const yvConnectBtnEl = container.querySelector<HTMLButtonElement>("[data-yv-connect-btn]")!;
  const yvConnectLabelEl = container.querySelector<HTMLElement>("[data-yv-connect-label]")!;
  const importFileInputEl = container.querySelector<HTMLInputElement>("[data-import-file-input]")!;
  const portInputWrapEl = container.querySelector<HTMLElement>("[data-port-input-wrap]")!;
  const portInputHlEl = container.querySelector<HTMLElement>("[data-port-input-hl]")!;
  const importInputEl = container.querySelector<HTMLTextAreaElement>("[data-import-input]")!;
  const exportFilenameEl = container.querySelector<HTMLElement>("[data-export-filename]")!;
  const portOutputEl = container.querySelector<HTMLElement>("[data-port-output]")!;
  const portStatsEl = container.querySelector<HTMLElement>("[data-port-stats]")!;
  const portNoticeEl = container.querySelector<HTMLElement>("[data-port-notice]")!;
  const yvReviewEl = container.querySelector<HTMLElement>("[data-yv-review]")!;

  // --- Hot-path caches & surgical DOM handles ---
  let cachedDocSource: string | null = null;
  let cachedDoc: ParsedDocument | null = null;
  const cachedQueryMap = new Map<string, QueryResult>();

  function getCachedDoc(source: string): ParsedDocument {
    if (cachedDoc !== null && cachedDocSource === source) return cachedDoc;
    cachedDocSource = source;
    cachedDoc = parseDocument(source);
    cachedQueryMap.clear();
    return cachedDoc;
  }

  function getCachedQuery(source: string, query: string): QueryResult {
    const doc = getCachedDoc(source);
    const hit = cachedQueryMap.get(query);
    if (hit) return hit;
    const res = evaluateQuery(query, doc, [], "BSB");
    if (cachedQueryMap.size > 48) cachedQueryMap.clear();
    cachedQueryMap.set(query, res);
    return res;
  }

  let railBtnEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(railEl.querySelectorAll<HTMLButtonElement>(".il-decade-btn"))
    : [];
  let lastRenderedVerseKey = hydratedFromSsr ? "ROM.8.1-2|1" : "";
  let lastOptionsSource: string | null = hydratedFromSsr ? ILLUSTRATIVE_LEAF_SOURCE : null;
  let lastRenderedScriptSource: string | null = hydratedFromSsr ? ILLUSTRATIVE_LEAF_SOURCE : null;
  let scriptLineEls: HTMLElement[] = hydratedFromSsr
    ? Array.from(scriptCodeEl.querySelectorAll<HTMLElement>(".il-code-line"))
    : [];
  let prevHotLines = new Set<number>(
    hydratedFromSsr
      ? scriptLineEls.filter((el) => el.dataset.hot === "true").map((el) => Number(el.dataset.line))
      : [],
  );
  let prevFocusLines = new Set<number>();
  let scriptScrollRaf: number | null = null;

  let sdkTabEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(sdkTabsEl.querySelectorAll<HTMLButtonElement>(".il-preset-btn"))
    : [];
  const sdkModeEls = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-sdk-mode]"));

  let anatomyRowEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(anatomyListEl.querySelectorAll<HTMLButtonElement>(".il-anatomy-row"))
    : [];
  let anatomyInitialized = hydratedFromSsr;
  let anatomyInputWrapEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-input-wrap]")
    : null;
  let anatomyHighlightEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-highlight]")
    : null;
  let anatomyInputEl: HTMLTextAreaElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLTextAreaElement>("[data-anatomy-input]")
    : null;
  let anatomyAfterEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-after]")
    : null;
  let anatomyLiveTagEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-live-tag]")
    : null;

  let importTabEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(importTabsEl.querySelectorAll<HTMLButtonElement>(".il-preset-btn"))
    : [];
  const exportTabEls = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-export-mode]"));
  const portCache = new Map<
    string,
    { ok: true; filename: string; isHtml: boolean; output: string; format: string; marks: number; notes: number; xrefs: number } | { ok: false; message: string }
  >();

  function setStatus(msg: string): void {
    copyStatusEl.textContent = msg;
    copyStatusEl.hidden = !msg;
    if (msg) {
      window.setTimeout(() => {
        if (copyStatusEl.textContent === msg) {
          copyStatusEl.textContent = "";
          copyStatusEl.hidden = true;
        }
      }, 2400);
    }
  }

  function findLineMatching(needle: string): number | null {
    const lines = demoSource.split("\n");
    const idx = lines.findIndex((l) => l.includes(needle));
    return idx >= 0 ? idx + 1 : null;
  }

  function hasHighlightOnRom81(): boolean {
    return demoSource.includes('mark blue "no condemnation"');
  }

  function verifyAiArtifact(doc: ParsedDocument, targetLine?: number | null): void {
    const aiArt =
      (targetLine
        ? doc.artifacts.find((a) => a.line === targetLine && a.blame.actorKind === "ai" && a.blame.status === "proposed")
        : null) ?? doc.artifacts.find((a) => a.blame.actorKind === "ai" && a.blame.status === "proposed");
    if (!aiArt) return;
    demoSource = verifyLineInSource(demoSource, aiArt.line, "human:dylan");
    activeSourceLine = aiArt.line;
    setStatus("Stamped verified human:dylan — AI attribution preserved.");
    renderWorkbench(true);
  }

  function renderComposerUi(): void {
    if (!accountBarEl.innerHTML.trim()) {
      accountBarEl.innerHTML = buildWorkbenchFooterHtml();
    }
    composerEl.hidden = !composerOpen;
    if (composerError) {
      composerErrorEl.hidden = false;
      composerErrorEl.textContent = composerError;
    } else {
      composerErrorEl.hidden = true;
      composerErrorEl.textContent = "";
    }
  }

  function stopAutoCycle(): void {
    autoCycleEnabled = false;
    if (autoCycleTimer !== null) {
      window.clearInterval(autoCycleTimer);
      autoCycleTimer = null;
    }
  }

  function selectFold(idx: number, scrollScript = true): void {
    const fold = DECADE_FOLDS[idx];
    if (!fold) return;
    activeFoldIndex = idx;
    customQlQuery = null;
    expandedResultKey = null;
    applyQueryPresetToBlocks(fold.query);
    activeRef = fold.ref;
    activeSourceLine = findLineMatching(fold.highlightLineMatch);
    renderDecades();
    renderWorkbench(scrollScript);
  }

  function startAutoCycle(): void {
    if (prefersReducedMotion || !autoCycleEnabled) return;
    if (autoCycleTimer !== null) window.clearInterval(autoCycleTimer);
    autoCycleTimer = window.setInterval(() => {
      if (!autoCycleEnabled || document.hidden || !isLandingVisible()) return;
      const railRect = railEl.getBoundingClientRect();
      if (railRect.bottom < 0 || railRect.top > window.innerHeight) return;
      const focused = document.activeElement;
      if (
        focused === qbTargetEl ||
        focused === qbScopeEl ||
        focused === qbAuthorEl ||
        focused === qbTagEl ||
        focused === qlInputEl ||
        focused === importInputEl
      ) {
        return;
      }
      const next = (activeFoldIndex + 1) % DECADE_FOLDS.length;
      withWasm(() => selectFold(next, true));
    }, 5500);
  }

  function renderDecades(): void {
    const autoVal = autoCycleEnabled ? "true" : "false";
    if (railBtnEls.length === 0) {
      railEl.innerHTML = buildDecadeRailHtml(activeFoldIndex, autoVal);
      railBtnEls = Array.from(railEl.querySelectorAll<HTMLButtonElement>(".il-decade-btn"));
    } else {
      for (let i = 0; i < railBtnEls.length; i++) {
        const btn = railBtnEls[i];
        const pressed = i === activeFoldIndex ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
        if (btn.dataset.auto !== autoVal) btn.dataset.auto = autoVal;
      }
    }
  }

  function renderVerseStage(_doc: ParsedDocument, items: readonly QueryResultItem[]): void {
    const snippet = VERSE_SNIPPETS[activeRef] ?? VERSE_SNIPPETS["ROM.8.1-2"];
    const hlActive = activeRef === "ROM.8.1-2" || activeRef === "ROM.8" ? hasHighlightOnRom81() : true;
    const verseKey = `${snippet.ref}|${hlActive ? "1" : "0"}`;
    if (verseKey === lastRenderedVerseKey) return;
    lastRenderedVerseKey = verseKey;

    verseStageEl.innerHTML = buildVerseStageHtml(snippet, hlActive);
    void items;
  }

  function ensureOptionPresent(selectEl: HTMLSelectElement, value: string, label: string): void {
    if (!value) return;
    for (let i = 0; i < selectEl.options.length; i++) {
      if (selectEl.options[i].value === value) return;
    }
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    selectEl.appendChild(opt);
  }

  function renderQueryBlocks(doc: ParsedDocument, activeSource: string, queryStr: string): void {
    if (lastOptionsSource !== activeSource) {
      lastOptionsSource = activeSource;

      const targets: readonly [typeof qbTarget, string][] = [
        ["notes", "Notes"],
        ["marks", "Highlights"],
        ["artifacts", "All study"],
        ["chains", "Chains"],
        ["reads", "Reading log"],
      ];
      qbTargetEl.innerHTML = targets.map(([val, lbl]) => `<option value="${val}">${lbl}</option>`).join("");

      const scopes = new Map<string, string>([
        ["", "Anywhere"],
        ["ROM", "Romans"],
        ["ROM.8", "Romans 8"],
        ["ROM.5", "Romans 5"],
      ]);
      for (const art of doc.artifacts) {
        const refStr = "ref" in art ? art.ref : art.from;
        const book = refStr.split(".")[0];
        if (book && !scopes.has(book)) scopes.set(book, humanRefLabel(book));
      }
      qbScopeEl.innerHTML = Array.from(scopes.entries())
        .map(([val, lbl]) => `<option value="${escapeHtml(val)}">${escapeHtml(lbl)}</option>`)
        .join("");

      const authors = new Map<string, string>([
        ["", "Anyone"],
        ["human:dylan", "Dylan"],
        ["human:clara", "Clara"],
        ["ai-unverified", "Unverified AI"],
      ]);
      for (const art of doc.artifacts) {
        if (art.blame.actorKind === "human" && !authors.has(art.blame.by)) {
          authors.set(art.blame.by, formatActorDisplay(art.blame.by));
        }
      }
      qbAuthorEl.innerHTML = Array.from(authors.entries())
        .map(([val, lbl]) => `<option value="${escapeHtml(val)}">${escapeHtml(lbl)}</option>`)
        .join("");

      const tags = new Set<string>(["#justification", "#adoption", "#family", "#assurance"]);
      for (const art of doc.artifacts) {
        if ("tags" in art) {
          for (const t of art.tags) tags.add(t);
        }
      }
      qbTagEl.innerHTML = [
        `<option value="">Any tag</option>`,
        ...Array.from(tags).map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`),
      ].join("");
    }

    ensureOptionPresent(qbScopeEl, qbScope, humanRefLabel(qbScope));
    ensureOptionPresent(qbAuthorEl, qbAuthor, formatActorDisplay(qbAuthor));
    ensureOptionPresent(qbTagEl, qbTag, qbTag);

    if (qbTargetEl.value !== qbTarget) qbTargetEl.value = qbTarget;
    qbTargetEl.dataset.active = "true";

    const hideScope = qbTarget === "chains";
    if (qbScopeEl.hidden !== hideScope) qbScopeEl.hidden = hideScope;
    if (qbScopeEl.value !== qbScope) qbScopeEl.value = qbScope;
    qbScopeEl.dataset.active = qbScope ? "true" : "false";

    if (qbAuthorEl.value !== qbAuthor) qbAuthorEl.value = qbAuthor;
    qbAuthorEl.dataset.active = qbAuthor ? "true" : "false";

    const hideTag = qbTarget === "reads" || qbTarget === "chains";
    if (qbTagEl.hidden !== hideTag) qbTagEl.hidden = hideTag;
    if (qbTagEl.value !== qbTag) qbTagEl.value = qbTag;
    qbTagEl.dataset.active = qbTag ? "true" : "false";

    if (qlEditorEl.hidden !== !qlEditorOpen) qlEditorEl.hidden = !qlEditorOpen;
    const expandedStr = qlEditorOpen ? "true" : "false";
    if (qlToggleBtnEl.getAttribute("aria-expanded") !== expandedStr) {
      qlToggleBtnEl.setAttribute("aria-expanded", expandedStr);
      qlToggleBtnEl.dataset.active = expandedStr;
    }
    if (qlInputEl.value !== queryStr && document.activeElement !== qlInputEl) {
      qlInputEl.value = queryStr;
    }
    qlHighlightEl.innerHTML = renderHighlightedQueryHtml(qlInputEl.value);
    qlHighlightEl.scrollLeft = qlInputEl.scrollLeft;
  }

  function renderWorkbench(shouldScrollScript = false): void {
    const activeSource = demoSource;
    const activeQuery = customQlQuery !== null ? customQlQuery : composeQueryFromBlocks();
    const doc = getCachedDoc(activeSource);
    const result = getCachedQuery(activeSource, activeQuery);

    renderQueryBlocks(doc, activeSource, activeQuery);

    const countText = result.ok
      ? `${result.items.length} ${result.items.length === 1 ? "match" : "matches"}`
      : "editing…";
    if (queryCountEl.textContent !== countText) queryCountEl.textContent = countText;

    renderVerseStage(doc, result.items);

    const focusedLines = new Set<number>();

    if (!result.ok) {
      resultsListEl.innerHTML = `<div class="il-query-error">${escapeHtml(result.error ?? "Finish typing a query like: notes where ref in ROM and tag = #justification")}</div>`;
    } else if (result.items.length === 0) {
      resultsListEl.innerHTML = `<div class="il-query-error">No entries match this exact combination—try switching Passage to Anywhere or Tag to Any tag.</div>`;
    } else {
      const visible = result.items.slice(0, 12);
      resultsListEl.innerHTML = visible
        .map((item) => {
          const itemKey = `${item.kind}:${item.sourceLine ?? item.id}`;
          const dateLabel = item.date ?? item.blame?.date ?? todayIsoDate();
          const isAi = item.blame?.actorKind === "ai";
          const isVerified = item.blame?.status === "verified" && isAi;
          const aiLabel = formatActorDisplay(item.blame?.by, { compactAi: true }) || "ai";
          const provHtml = isAi
            ? isVerified
              ? `<span class="il-ai-pill is-verified">${escapeHtml(aiLabel)} ✓</span>`
              : `<span class="il-ai-pill">${escapeHtml(aiLabel)} · proposed</span><button type="button" class="il-inline-verify" data-action="verify-ai" data-verify-line="${item.sourceLine ?? ""}">Verify</button>`
            : escapeHtml(formatActorDisplay(item.blame?.by ?? "human:dylan"));
          const isExpanded = expandedResultKey === itemKey;
          const isSelected = isExpanded || (activeSourceLine !== null && item.sourceLine === activeSourceLine);
          let backingArtifact: Artifact | null = null;
          let backingChain: ChainDef | null = null;
          if (isExpanded) {
            backingArtifact =
              doc.artifacts.find((a) => a.id === item.id || (item.sourceLine != null && a.line === item.sourceLine)) ??
              null;
            backingChain =
              item.kind === "chain"
                ? doc.chains.find((c) => item.sourceLine != null && c.line === item.sourceLine) ?? null
                : null;
            const sLine = backingArtifact?.line ?? backingChain?.line ?? item.sourceLine ?? null;
            const eLine = backingArtifact?.endLine ?? backingChain?.endLine ?? sLine;
            if (sLine !== null && eLine !== null) {
              for (let ln = sLine; ln <= eLine; ln++) focusedLines.add(ln);
            }
          }

          return `
            <div class="il-result-item" role="listitem" data-expanded="${isExpanded ? "true" : "false"}">
              <div
                class="il-result-row"
                role="button"
                tabindex="0"
                aria-expanded="${isExpanded ? "true" : "false"}"
                data-res-key="${escapeHtml(itemKey)}"
                data-res-ref="${escapeHtml(item.ref)}"
                data-res-line="${item.sourceLine ?? ""}"
                data-selected="${isSelected ? "true" : "false"}"
              >
                <span class="il-res-date">${escapeHtml(dateLabel)}</span>
                <span class="il-res-ref">${escapeHtml(humanRefLabel(item.ref))}</span>
                <span class="il-res-summary">${renderResultSummaryHtml(item)}</span>
                <span class="il-res-prov" data-ai="${isAi && !isVerified ? "true" : "false"}" data-verified="${isVerified ? "true" : "false"}">
                  ${provHtml}
                </span>
                ${renderChevronSvg()}
              </div>
              ${isExpanded ? renderResultDetailHtml(item, backingArtifact, backingChain) : ""}
            </div>
          `;
        })
        .join("");
    }

    const nextHotLines = new Set<number>(focusedLines);
    if (activeSourceLine !== null) nextHotLines.add(activeSourceLine);
    if (result.ok) {
      for (const item of result.items.slice(0, 6)) {
        if (item.sourceLine) nextHotLines.add(item.sourceLine);
      }
    }

    if (lastRenderedScriptSource !== activeSource) {
      lastRenderedScriptSource = activeSource;
      const tokenizedLines = tokenizeScript(activeSource);
      scriptCodeEl.innerHTML = tokenizedLines
        .map((tokens, i) => {
          const lineNum = i + 1;
          const focused = focusedLines.has(lineNum);
          const hot = nextHotLines.has(lineNum);
          return `
            <div class="il-code-line" data-line="${lineNum}" data-hot="${hot ? "true" : "false"}" data-focus="${focused ? "true" : "false"}">
              <span class="il-ln">${String(lineNum).padStart(2, "0")}</span>
              <span class="il-code-text">${renderHighlightedTokens(tokens)}</span>
            </div>
          `;
        })
        .join("");
      scriptLineEls = Array.from(scriptCodeEl.querySelectorAll<HTMLElement>(".il-code-line"));
      prevHotLines = nextHotLines;
      prevFocusLines = focusedLines;
    } else {
      for (const ln of prevHotLines) {
        if (!nextHotLines.has(ln)) {
          const row = scriptLineEls[ln - 1];
          if (row) row.dataset.hot = "false";
        }
      }
      for (const ln of nextHotLines) {
        if (!prevHotLines.has(ln)) {
          const row = scriptLineEls[ln - 1];
          if (row) row.dataset.hot = "true";
        }
      }
      for (const ln of prevFocusLines) {
        if (!focusedLines.has(ln)) {
          const row = scriptLineEls[ln - 1];
          if (row) row.dataset.focus = "false";
        }
      }
      for (const ln of focusedLines) {
        if (!prevFocusLines.has(ln)) {
          const row = scriptLineEls[ln - 1];
          if (row) row.dataset.focus = "true";
        }
      }
      prevHotLines = nextHotLines;
      prevFocusLines = focusedLines;
    }

    if (shouldScrollScript && activeSourceLine !== null) {
      const targetLine = activeSourceLine;
      if (scriptScrollRaf !== null) window.cancelAnimationFrame(scriptScrollRaf);
      scriptScrollRaf = window.requestAnimationFrame(() => {
        scriptScrollRaf = null;
        const targetRow = scriptLineEls[targetLine - 1];
        if (!targetRow) return;
        const top = targetRow.offsetTop - scriptCodeEl.clientHeight / 3;
        scriptCodeEl.scrollTo({
          top: Math.max(0, top),
          behavior: prefersReducedMotion ? "auto" : "smooth",
        });
      });
    }
  }

  function renderSdkPanel(): void {
    const sdk = SDK_EXAMPLES.find((item) => item.id === activeSdkId) ?? SDK_EXAMPLES[0];
    if (sdkTabEls.length === 0) {
      sdkTabsEl.innerHTML = buildSdkTabsHtml(sdk.id);
      sdkTabEls = Array.from(sdkTabsEl.querySelectorAll<HTMLButtonElement>(".il-preset-btn"));
    } else {
      for (let i = 0; i < sdkTabEls.length; i++) {
        const btn = sdkTabEls[i];
        const pressed = btn.dataset.sdkId === sdk.id ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
      }
    }
    for (let i = 0; i < sdkModeEls.length; i++) {
      const btn = sdkModeEls[i];
      const pressed = btn.dataset.sdkMode === activeSdkMode ? "true" : "false";
      if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
    }
    const rawCode = activeSdkMode === "import" ? sdk.importCode : sdk.exportCode;
    sdkCodeEl.innerHTML = renderHighlightedSdkCode(rawCode, sdk.id);
    if (sdkInstallEl.textContent !== sdk.install) sdkInstallEl.textContent = sdk.install;
    if (sdkRuntimeEl.textContent !== sdk.runtimeNote) sdkRuntimeEl.textContent = sdk.runtimeNote;
  }

  function gentleSyntaxNudge(raw: string, activeId: string): string {
    const trimmed = raw.trim();
    if (!trimmed) {
      return "Start typing a .leaf line, or click Reset to restore the example.";
    }
    if (trimmed.startsWith("@") || activeId === "anchor") {
      return "Finish the passage reference—e.g. @ROM.8.1-2, @ROM.8.1, or @JHN.3.16.";
    }
    if (trimmed.startsWith("mark") || activeId === "mark") {
      return 'Keep going: mark blue "no condemnation" #justification [date 1998-04-12]';
    }
    if (trimmed.startsWith("note") || activeId === "note") {
      return "Keep going: note: #tag followed by indented prose or - bullets.";
    }
    if (trimmed.startsWith("xref") || activeId === "xref") {
      return "Keep going: xref -> ROM.5.1, JHN.3.18 [rel parallel]";
    }
    if (trimmed.startsWith("read") || activeId === "read") {
      return 'Keep going: read 2026-12-17 [plan "Church 2026"]';
    }
    if (trimmed.startsWith("chain") || activeId === "chain") {
      return 'Keep going: chain "Theme" [rel fulfills] with indented GEN.3.15 -> ROM.8.3';
    }
    return "Keep typing a valid .leaf statement, or click Reset to restore this example.";
  }

  function suggestRefsWithGrabBcv(raw: string): { canonical: string; label: string }[] {
    const query = raw.trim().replace(/^@+/, "");
    if (!query) return [];
    const seen = new Set<string>();
    const out: { canonical: string; label: string }[] = [];

    const auto = autocompletePassage(query);
    if (Array.isArray(auto)) {
      for (const item of auto) {
        if (item.canonical && !seen.has(item.canonical)) {
          seen.add(item.canonical);
          out.push({ canonical: item.canonical, label: item.label || humanRefLabel(item.canonical) });
          if (out.length >= 3) break;
        }
      }
    }

    const found = findAnyPassage(query);
    if (found?.canonical && !seen.has(found.canonical) && out.length < 4) {
      seen.add(found.canonical);
      out.push({ canonical: found.canonical, label: humanRefLabel(found.canonical) });
    }
    return out.slice(0, 3);
  }

  function renderSyntaxNudgeHtml(raw: string, activeId: string): string {
    const trimmed = raw.trim();
    const isRefLike = trimmed.startsWith("@") || activeId === "anchor";
    const suggestions = isRefLike ? suggestRefsWithGrabBcv(trimmed) : [];
    const nudgeText = gentleSyntaxNudge(raw, activeId);

    if (suggestions.length > 0) {
      const chips = suggestions
        .map(
          (s) =>
            `<button type="button" class="il-nudge-chip" data-apply-ref="@${escapeHtml(s.canonical)}">@${escapeHtml(s.canonical)} <span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("");
      return `
        <div class="il-after-nudge">
          <div class="il-nudge-text">Try a canonical passage reference:</div>
          <div class="il-nudge-chips">${chips}</div>
        </div>
      `;
    }

    return `<div class="il-after-nudge"><div class="il-nudge-text">${escapeHtml(nudgeText)}</div></div>`;
  }

  function renderAnatomyAfterHtml(raw: string): { ok: boolean; html: string } {
    const trimmed = raw.trim();
    const indented = trimmed
      .split("\n")
      .map((line) => (line.trim() ? `  ${line}` : ""))
      .join("\n");
    const wrapped =
      trimmed.startsWith("@") || /^(chain|rule)\s+/.test(trimmed)
        ? `by human:dylan\nv11n eng\n${raw}`
        : `by human:dylan\nv11n eng\n@ROM.8.1-2\n${indented}`;
    const doc = parseDocument(wrapped);
    if (doc.diagnostics.length > 0) {
      return {
        ok: false,
        html: renderSyntaxNudgeHtml(raw, activeAnatomyId),
      };
    }

    const art = doc.artifacts[0];
    if (art?.kind === "mark") {
      const baseVerse = VERSE_SNIPPETS["ROM.8.1-2"].text;
      const styleCls = `il-hl il-hl-${art.style}`;
      let renderedVerse = escapeHtml(baseVerse);
      const matchSpan = art.quote ? findPhraseSpan(baseVerse, art.quote) : null;
      if (matchSpan) {
        const exact = baseVerse.slice(matchSpan.start, matchSpan.end);
        renderedVerse =
          escapeHtml(baseVerse.slice(0, matchSpan.start)) +
          `<mark class="${styleCls}">${escapeHtml(exact)}</mark>` +
          escapeHtml(baseVerse.slice(matchSpan.end));
      } else if (art.quote) {
        renderedVerse = `<mark class="${styleCls}">“${escapeHtml(art.quote)}”</mark>`;
      }
      const tags = art.tags.map((t) => `<span>${escapeHtml(t)}</span>`).join("");
      return {
        ok: true,
        html: `
          <div class="il-after-head">
            <span class="il-after-ref">Romans 8:1–2 <span class="il-verse-tr">BSB</span></span>
            <span class="il-after-kind">${escapeHtml(art.style)} highlight</span>
          </div>
          <p class="il-after-verse">${renderedVerse}</p>
          <div class="il-after-meta">
            <span class="il-detail-tags">${tags}</span>
            <span>${escapeHtml(art.blame.date ?? "")}</span>
          </div>
        `,
      };
    }

    if (art?.kind === "note") {
      const body =
        art.outlineLines && art.outlineLines.length > 0
          ? `<ul class="il-detail-bullets">${art.outlineLines.map((l) => `<li>${formatRichNoteText(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>`
          : `<p class="il-detail-body">${formatRichNoteText(art.text)}</p>`;
      const tags = art.tags.map((t) => `<span>${escapeHtml(t)}</span>`).join("");
      return {
        ok: true,
        html: `
          <div class="il-after-head">
            <span class="il-after-ref">${escapeHtml(humanRefLabel(art.ref))}</span>
            <span class="il-after-kind">margin note</span>
          </div>
          ${body}
          <div class="il-after-meta">
            <span class="il-detail-tags">${tags}</span>
            <span>${escapeHtml(art.blame.date ?? "")}</span>
          </div>
        `,
      };
    }

    if (doc.chains.length > 0) {
      const ch = doc.chains[0];
      const seq = ch.refs
        .map((r) => `<span>${escapeHtml(humanRefLabel(r))}</span>`)
        .join(renderInlineArrowSvg(false));
      return {
        ok: true,
        html: `
          <div class="il-after-head">
            <span class="il-after-ref">${escapeHtml(ch.name)}</span>
            <span class="il-after-kind">${escapeHtml(ch.rel)} · ${ch.refs.length} hops</span>
          </div>
          <div class="il-detail-chain-seq">${seq}</div>
        `,
      };
    }

    if (art?.kind === "xref") {
      const allXrefs = doc.artifacts.filter((a): a is Extract<Artifact, { kind: "xref" }> => a.kind === "xref");
      const targets = allXrefs.map((x) => `<span>${escapeHtml(humanRefLabel(x.to))}</span>`).join(", ");
      return {
        ok: true,
        html: `
          <div class="il-after-head">
            <span class="il-after-ref">Cross-reference</span>
            <span class="il-after-kind">${escapeHtml(art.rel)}</span>
          </div>
          <div class="il-detail-chain-seq">
            <span>${escapeHtml(humanRefLabel(art.from))}</span>
            ${renderInlineArrowSvg(art.bidirectional)}
            <span>${targets}</span>
          </div>
          <div class="il-after-meta">
            ${
              art.blame.actorKind === "ai"
                ? `<span class="il-ai-pill${art.blame.status === "verified" ? " is-verified" : ""}">${escapeHtml(formatActorDisplay(art.blame.by))}</span>`
                : `<span>${escapeHtml(formatActorDisplay(art.blame.by))}</span>`
            }
            <span>${art.bidirectional ? "mutual" : "one-way"}</span>
          </div>
        `,
      };
    }

    if (art?.kind === "read") {
      const allReads = doc.artifacts.filter((a): a is Extract<Artifact, { kind: "read" }> => a.kind === "read");
      const dates = allReads.map((r) => `<span class="il-after-date">${escapeHtml(r.date)}</span>`).join("");
      return {
        ok: true,
        html: `
          <div class="il-after-head">
            <span class="il-after-ref">${escapeHtml(humanRefLabel(art.ref))}</span>
            <span class="il-after-kind">${allReads.length} ${allReads.length === 1 ? "pass" : "passes"}</span>
          </div>
          <div class="il-after-dates">${dates}</div>
          ${art.plan ? `<div class="il-after-meta"><span>Plan: ${escapeHtml(art.plan)}</span></div>` : ""}
        `,
      };
    }

    if (trimmed.startsWith("@")) {
      const ref = parseRef(trimmed.slice(1));
      if (ref) {
        const snippet = VERSE_SNIPPETS[ref.canonical];
        return {
          ok: true,
          html: `
            <div class="il-after-head">
              <span class="il-after-ref">${escapeHtml(humanRefLabel(ref.canonical))} <span class="il-verse-tr">${escapeHtml(ref.canonical)}</span></span>
              <span class="il-after-kind">canonical anchor</span>
            </div>
            ${snippet ? `<p class="il-after-verse">${escapeHtml(snippet.text)}</p>` : `<p class="il-after-meta">Validated offline across 85 books (v11n: eng).</p>`}
          `,
        };
      }
      return { ok: false, html: renderSyntaxNudgeHtml(raw, "anchor") };
    }

    return { ok: true, html: `<div class="il-after-meta">Valid .leaf line</div>` };
  }

  function updateAnatomyHighlight(): void {
    const hl = anatomyHighlightEl ?? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-highlight]");
    if (hl) hl.innerHTML = renderHighlightedScriptHtml(anatomyDraftText);
  }

  function updateAnatomyPreview(): void {
    updateAnatomyHighlight();
    const out = anatomyAfterEl ?? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-after]");
    const tag = anatomyLiveTagEl ?? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-live-tag]");
    if (!out) return;
    const rendered = renderAnatomyAfterHtml(anatomyDraftText);
    out.dataset.ok = rendered.ok ? "true" : "false";
    out.innerHTML = rendered.html;
    if (tag) {
      tag.dataset.state = rendered.ok ? "live" : "typing";
      tag.textContent = rendered.ok ? "Live WASM" : "Guidance";
    }
  }

  function renderSyntaxAnatomy(): void {
    const active = SYNTAX_ANATOMY.find((item) => item.id === activeAnatomyId) ?? SYNTAX_ANATOMY[0];

    if (anatomyRowEls.length === 0) {
      anatomyListEl.innerHTML = buildAnatomyListHtml(active.id);
      anatomyRowEls = Array.from(anatomyListEl.querySelectorAll<HTMLButtonElement>(".il-anatomy-row"));
    } else {
      for (let i = 0; i < anatomyRowEls.length; i++) {
        const btn = anatomyRowEls[i];
        const pressed = btn.dataset.anatomyId === active.id ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
      }
    }

    if (!anatomyInitialized) {
      anatomyInitialized = true;
      anatomyDetailEl.innerHTML = `
        <div class="il-anatomy-stage il-anatomy-source">
          <div class="il-anatomy-stage-head">
            <span>.leaf source</span>
            <button type="button" class="il-script-btn il-ico-btn" data-action="reset-anatomy-draft" aria-label="Reset example" title="Reset example">${renderResetIconSvg()}</button>
          </div>
          <div class="il-anatomy-stage-body" data-anatomy-input-wrap>${buildAnatomyEditorHtml(anatomyDraftText)}</div>
        </div>
        <div class="il-anatomy-stage il-anatomy-stage--after">
          <div class="il-anatomy-stage-head">
            <span>Rendered view</span>
            <span class="il-anatomy-live-tag" data-anatomy-live-tag data-state="live">Live WASM</span>
          </div>
          <div class="il-anatomy-stage-body il-anatomy-after" data-anatomy-after data-ok="true"></div>
        </div>
      `;
      anatomyInputWrapEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-input-wrap]");
      anatomyHighlightEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-highlight]");
      anatomyInputEl = anatomyDetailEl.querySelector<HTMLTextAreaElement>("[data-anatomy-input]");
      anatomyAfterEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-after]");
      anatomyLiveTagEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-live-tag]");
    }

    if (anatomyInputWrapEl && !anatomyInputEl) {
      anatomyInputWrapEl.innerHTML = buildAnatomyEditorHtml(anatomyDraftText);
      anatomyHighlightEl = anatomyInputWrapEl.querySelector<HTMLElement>("[data-anatomy-highlight]");
      anatomyInputEl = anatomyInputWrapEl.querySelector<HTMLTextAreaElement>("[data-anatomy-input]");
    }
    if (anatomyInputEl && anatomyInputEl.value !== anatomyDraftText) {
      anatomyInputEl.value = anatomyDraftText;
      anatomyInputEl.scrollTop = 0;
      anatomyInputEl.scrollLeft = 0;
      if (anatomyHighlightEl) {
        anatomyHighlightEl.scrollTop = 0;
        anatomyHighlightEl.scrollLeft = 0;
      }
    }

    updateAnatomyPreview();
  }

  function renderProvenanceDemo(): void {
    const baseDoc = `by human:dylan\nv11n eng\n@ROM.8.15-17\n  xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]\n`;
    const activeDoc = provDemoVerified ? verifyLineInSource(baseDoc, 4, "human:dylan") : baseDoc;
    const activeLine = activeDoc.split("\n")[3]?.trim() ?? "";
    const parsed = parseDocument(activeDoc);
    const art = parsed.artifacts[0];
    const verified = art?.blame.status === "verified";

    const renderedLineHtml = renderHighlightedProvenanceLine(activeLine);

    const checkSvg = `<svg class="il-prov-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.25 6.25L4.75 8.75L9.75 3.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    provSpecimenEl.innerHTML = `
      <div class="il-prov-state">
        <div class="il-prov-state-head">
          <span class="il-prov-label ${verified ? "il-prov-label--ok" : "il-prov-label--ai"}">
            ${verified ? `${checkSvg}Verified by dylan · AI Attribution Preserved` : "Proposed · AI Draft"}
          </span>
          <button
            type="button"
            class="${verified ? "il-mini-action il-ico-btn" : "il-mini-action"}"
            data-action="toggle-prov-demo"
            data-active="${verified ? "true" : "false"}"
            aria-label="${verified ? "Reset to proposed" : "Verify as dylan"}"
            title="${verified ? "Reset to proposed" : "Verify as dylan"}"
          >
            ${verified ? renderResetIconSvg() : `${checkSvg}Verify`}
          </button>
        </div>
        <code class="il-prov-code">${renderedLineHtml}</code>
      </div>
      <div class="il-prov-meta-line">
        <span>Original author: <code class="il-prov-author-ai">by ai:gemini-4-neon</code></span>
        <span class="il-prov-status" data-verified="${verified ? "true" : "false"}">Status: <strong>${verified ? "verified" : "proposed"}</strong></span>
      </div>
    `;
  }

  function renderPortability(): void {
    const isSampleActive = (sample: ImportSample): boolean =>
      sample.id === activeImportSample.id &&
      (importFilename === sample.filename ||
        (sample.id === "youversion" && importFilename === "youversion-account.json"));

    if (importTabEls.length === 0) {
      importTabsEl.innerHTML = buildImportTabsHtml(activeImportSample.id, importFilename);
      importTabEls = Array.from(importTabsEl.querySelectorAll<HTMLButtonElement>(".il-preset-btn"));
    } else {
      for (let i = 0; i < importTabEls.length; i++) {
        const btn = importTabEls[i];
        const sample = IMPORT_SAMPLES[i];
        const pressed = sample && isSampleActive(sample) ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
      }
    }

    const showYouVersionBtn =
      activeImportSample.id === "youversion" &&
      (youversionConfig.enabled || isLocalLandingHost || youversionBusy);
    yvConnectBtnEl.hidden = !showYouVersionBtn;
    yvConnectBtnEl.disabled = youversionBusy;
    const nextYvLabel = youversionBusy ? "Importing…" : "Connect YouVersion";
    if (yvConnectLabelEl.textContent !== nextYvLabel) yvConnectLabelEl.textContent = nextYvLabel;

    if (importFilenameEl.textContent !== importFilename) importFilenameEl.textContent = importFilename;
    if (importInputEl.value !== importInputText) {
      importInputEl.value = importInputText;
      importInputEl.scrollTop = 0;
      importInputEl.scrollLeft = 0;
    }
    const isLeafInput = importFilename.toLowerCase().endsWith(".leaf");
    portInputWrapEl.dataset.hlLeaf = isLeafInput ? "true" : "false";
    if (isLeafInput) {
      portInputHlEl.innerHTML = renderHighlightedScriptHtml(importInputText);
      portInputHlEl.scrollTop = importInputEl.scrollTop;
      portInputHlEl.scrollLeft = importInputEl.scrollLeft;
    } else if (portInputHlEl.textContent) {
      portInputHlEl.textContent = "";
    }

    for (let i = 0; i < exportTabEls.length; i++) {
      const btn = exportTabEls[i];
      const pressed = btn.dataset.exportMode === exportViewMode ? "true" : "false";
      if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
    }

    const cacheKey = `${exportViewMode}|${importFilename}|${importInputText}`;
    let cached = portCache.get(cacheKey);
    if (!cached) {
      try {
        const converted = importToLeaf(importInputText, {
          format: "auto",
          filename: importFilename,
          by: "human:dylan",
        });
        const isMd = exportViewMode === "markdown";
        cached = {
          ok: true,
          filename: isMd ? "converted-study.md" : "converted-study.leaf",
          isHtml: !isMd,
          output: isMd
            ? exportToMarkdown(converted.source)
            : tokenizeScript(converted.source)
                .map((toks) => renderHighlightedTokens(toks))
                .join("\n"),
          format: converted.format,
          marks: converted.importedMarks,
          notes: converted.importedNotes,
          xrefs: converted.importedXrefs,
        };
      } catch (err) {
        cached = {
          ok: false,
          message:
            err instanceof Error
              ? `Could not convert this snippet yet: ${err.message}`
              : "Paste YouVersion JSON, Logos CSV, Obsidian Markdown, or a .leaf file to convert.",
        };
      }
      if (portCache.size > 24) portCache.clear();
      portCache.set(cacheKey, cached);
    }

    if (cached.ok) {
      if (exportFilenameEl.textContent !== cached.filename) exportFilenameEl.textContent = cached.filename;
      if (cached.isHtml) portOutputEl.innerHTML = cached.output;
      else portOutputEl.textContent = cached.output;
      const marksLbl = `${cached.marks} ${cached.marks === 1 ? "highlight" : "highlights"}`;
      const notesLbl = `${cached.notes} ${cached.notes === 1 ? "note" : "notes"}`;
      const xrefsPart = cached.xrefs > 0 ? ` · ${cached.xrefs} ${cached.xrefs === 1 ? "xref" : "xrefs"}` : "";
      portStatsEl.innerHTML = `
        <span>${escapeHtml(cached.format)} · ${marksLbl} · ${notesLbl}${xrefsPart}</span>
        <button type="button" class="il-btn-compose" data-action="merge-into-demo">Merge into demo .leaf</button>
      `;
    } else {
      exportFilenameEl.textContent = "conversion-note";
      portOutputEl.textContent = cached.message;
      portStatsEl.innerHTML = `<span>Waiting for valid input</span>`;
    }

    if (youversionReview) {
      yvReviewEl.hidden = false;
      yvReviewEl.dataset.kind = youversionReview.kind;
      const badgeLabel =
        youversionReview.kind === "busy"
          ? "Importing"
          : youversionReview.kind === "ready"
            ? youversionReview.savedLeafName
              ? `Saved as ${youversionReview.savedLeafName}`
              : "Ready to import"
            : youversionReview.kind === "empty"
              ? "0 notes found"
              : "Import error";
      const detailItems = youversionReview.details
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join("");
      const parsedItem = youversionReview.parsedSummary
        ? `<li class="il-yv-review-parsed">${escapeHtml(youversionReview.parsedSummary)}</li>`
        : "";
      const warningItems = youversionReview.warnings
        .map((line) => `<li class="il-yv-review-warn">${escapeHtml(line)}</li>`)
        .join("");
      const tagRowHtml = youversionReview.hasArtifacts
        ? `
          <div class="il-yv-tag-row" role="group" aria-label="Optional tag when merging into demo .leaf">
            <span class="il-yv-tag-lbl">Merge tag:</span>
            <button type="button" class="il-yv-tag-chip" data-yv-tag-mode="none" aria-pressed="${yvMergeTagMode === "none" ? "true" : "false"}">No tags</button>
            <button type="button" class="il-yv-tag-chip" data-yv-tag-mode="youversion" aria-pressed="${yvMergeTagMode === "youversion" ? "true" : "false"}">#youversion</button>
            <button type="button" class="il-yv-tag-chip" data-yv-tag-mode="custom" aria-pressed="${yvMergeTagMode === "custom" ? "true" : "false"}">Custom</button>
            ${
              yvMergeTagMode === "custom"
                ? `<input type="text" class="il-yv-tag-input" data-yv-custom-tag placeholder="#custom-tag" value="${escapeHtml(yvMergeCustomTag)}" aria-label="Custom merge tag" />`
                : ""
            }
          </div>
        `
        : "";
      const primaryBtn = youversionReview.hasArtifacts
        ? `<a class="il-btn-compose il-yv-open-reader" href="/" data-full-nav="1">Open in Reader ${renderArrowUpRightIconSvg()}</a>`
        : youversionReview.kind !== "busy"
          ? `<button type="button" class="il-mini-action" data-action="connect-youversion">Retry YouVersion</button>`
          : "";
      const secondaryBtns = youversionReview.hasArtifacts
        ? `
          <button type="button" class="il-mini-action il-ico-btn" data-action="download-converted" aria-label="Download ${escapeHtml(youversionReview.savedLeafName ?? "youversion.leaf")}" title="Download ${escapeHtml(youversionReview.savedLeafName ?? "youversion.leaf")}">${renderDownloadIconSvg()}</button>
          <button type="button" class="il-link-btn il-ico-btn" data-action="copy-converted" aria-label="Copy .leaf" title="Copy .leaf">${renderCopyIconSvg()}</button>
        `
        : "";
      yvReviewEl.innerHTML = `
        <div class="il-yv-review-head">
          <div class="il-yv-review-title-wrap">
            <span class="il-yv-review-badge">${escapeHtml(badgeLabel)}</span>
            <strong class="il-yv-review-title">${escapeHtml(youversionReview.headline)}</strong>
          </div>
          ${youversionReview.kind !== "busy" ? `<button type="button" class="il-link-btn il-ico-btn" data-action="dismiss-yv-review" aria-label="Dismiss" title="Dismiss">${renderCloseIconSvg()}</button>` : ""}
        </div>
        <ul class="il-yv-review-list">
          ${parsedItem}
          ${detailItems}
          ${warningItems}
        </ul>
        ${tagRowHtml}
        ${
          primaryBtn || secondaryBtns
            ? `<div class="il-yv-review-actions">${primaryBtn}${secondaryBtns}</div>`
            : ""
        }
      `;
    } else {
      yvReviewEl.hidden = true;
      yvReviewEl.innerHTML = "";
    }

    if (importFeedback) {
      portNoticeEl.hidden = false;
      portNoticeEl.dataset.kind = importFeedbackKind;
      const wbAction = importFeedbackShowWorkbench
        ? `<button type="button" class="il-link-btn" data-action="view-imported-top" title="View in workbench">Inspect ${renderArrowUpIconSvg()}</button>`
        : "";
      const extAction =
        importFeedbackActionHref && importFeedbackActionLabel
          ? `<a class="il-mini-action il-yv-open-reader" href="${escapeHtml(importFeedbackActionHref)}">${escapeHtml(importFeedbackActionLabel)}</a>`
          : "";
      portNoticeEl.innerHTML = `
        <span>${escapeHtml(importFeedback)}</span>
        <span class="il-account-actions">
          ${extAction}
          ${wbAction}
          <button type="button" class="il-link-btn il-ico-btn" data-action="dismiss-import-notice" aria-label="Dismiss" title="Dismiss">${renderCloseIconSvg()}</button>
        </span>
      `;
    } else {
      portNoticeEl.hidden = true;
      portNoticeEl.innerHTML = "";
    }
  }

  function resolveLandingMergeTags(): string[] {
    if (!youversionReview || yvMergeTagMode === "none") return [];
    if (yvMergeTagMode === "youversion") return ["#youversion"];
    const out: string[] = [];
    for (const part of yvMergeCustomTag.split(/[\s,]+/)) {
      const t = normalizeTag(part);
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  }

  // Event delegation
  container.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const readerLink = target.closest<HTMLAnchorElement>('a[href="/"]');
    if (
      readerLink &&
      readerLink.dataset.fullNav !== "1" &&
      options.onOpenReader &&
      ev.button === 0 &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.shiftKey &&
      !ev.altKey
    ) {
      ev.preventDefault();
      options.onOpenReader();
      return;
    }

    const foldBtn = target.closest<HTMLElement>("[data-fold-index]");
    if (foldBtn) {
      const idx = Number(foldBtn.dataset.foldIndex);
      if (!Number.isNaN(idx) && DECADE_FOLDS[idx]) {
        stopAutoCycle();
        withWasm(() => selectFold(idx, true));
      }
      return;
    }

    const sdkTab = target.closest<HTMLElement>("[data-sdk-id]");
    if (sdkTab?.dataset.sdkId) {
      const nextId = sdkTab.dataset.sdkId as SdkId;
      if (SDK_EXAMPLES.some((s) => s.id === nextId)) {
        activeSdkId = nextId;
        renderSdkPanel();
      }
      return;
    }

    const sdkModeBtn = target.closest<HTMLElement>("[data-sdk-mode]");
    if (sdkModeBtn?.dataset.sdkMode === "export" || sdkModeBtn?.dataset.sdkMode === "import") {
      activeSdkMode = sdkModeBtn.dataset.sdkMode;
      renderSdkPanel();
      return;
    }

    const actionEl = target.closest<HTMLElement>("[data-action]");
    const action = actionEl?.dataset.action;
    if (action) {
      if (action === "toggle-ql-editor") {
        stopAutoCycle();
        qlEditorOpen = !qlEditorOpen;
        if (qlEditorOpen && customQlQuery === null) {
          qlInputEl.value = composeQueryFromBlocks();
        }
        withWasm(() => {
          renderWorkbench(false);
          if (qlEditorOpen) {
            qlInputEl.focus();
            qlInputEl.setSelectionRange(qlInputEl.value.length, qlInputEl.value.length);
          }
        });
      } else if (action === "reset-ql-editor") {
        customQlQuery = null;
        qlEditorOpen = false;
        withWasm(() => renderWorkbench(false));
      } else if (action === "toggle-composer") {
        stopAutoCycle();
        composerOpen = !composerOpen;
        composerError = null;
        renderComposerUi();
        if (composerOpen) {
          withWasm(() => {
            composeRefEl.value = humanRefLabel(activeRef);
            composeBodyEl.focus();
          });
        }
      } else if (action === "close-composer") {
        composerOpen = false;
        composerError = null;
        renderComposerUi();
      } else if (action === "verify-ai") {
        stopAutoCycle();
        const ln = Number(actionEl?.dataset.verifyLine);
        withWasm(() => verifyAiArtifact(parseDocument(demoSource), Number.isFinite(ln) && ln > 0 ? ln : null));
      } else if (action === "copy-leaf") {
        const btn = actionEl as HTMLButtonElement | null;
        void navigator.clipboard?.writeText(demoSource).then(() => {
          setStatus("Copied dylan-bible.leaf to clipboard.");
          if (btn) {
            btn.innerHTML = renderCheckIconSvg();
            window.setTimeout(() => {
              if (btn.isConnected) btn.innerHTML = renderCopyIconSvg();
            }, 1400);
          }
        });
      } else if (action === "download-leaf") {
        downloadTextFile("dylan-bible.leaf", demoSource);
        setStatus("Downloaded dylan-bible.leaf.");
      } else if (action === "copy-sdk-snippet") {
        const sdk = SDK_EXAMPLES.find((item) => item.id === activeSdkId) ?? SDK_EXAMPLES[0];
        const text = activeSdkMode === "import" ? sdk.importCode : sdk.exportCode;
        void navigator.clipboard?.writeText(text).then(() => {
          if (sdkCopyBtnEl) {
            sdkCopyBtnEl.innerHTML = renderCheckIconSvg();
            window.setTimeout(() => {
              if (sdkCopyBtnEl.isConnected) sdkCopyBtnEl.innerHTML = renderCopyIconSvg();
            }, 1400);
          }
        });
      } else if (action === "download-converted") {
        withWasm(() => {
          const converted = importToLeaf(importInputText, {
            format: "auto",
            filename: importFilename,
            by: "human:dylan",
          });
          if (exportViewMode === "markdown") {
            downloadTextFile("converted-study.md", exportToMarkdown(converted.source));
          } else {
            downloadTextFile("converted-study.leaf", converted.source);
          }
        });
      } else if (action === "copy-converted") {
        const btn = actionEl as HTMLButtonElement | null;
        withWasm(() => {
          try {
            const converted = importToLeaf(importInputText, {
              format: "auto",
              filename: importFilename,
              by: "human:dylan",
            });
            const payload = exportViewMode === "markdown" ? exportToMarkdown(converted.source) : converted.source;
            void navigator.clipboard?.writeText(payload).then(() => {
              importFeedbackKind = "info";
              importFeedbackShowWorkbench = false;
              importFeedback = `Copied ${exportViewMode === "markdown" ? "Markdown" : ".leaf"} output to clipboard.`;
              if (btn) {
                btn.innerHTML = renderCheckIconSvg();
                window.setTimeout(() => {
                  if (btn.isConnected) btn.innerHTML = renderCopyIconSvg();
                }, 1400);
              }
              renderPortability();
            });
          } catch {
            // Ignore invalid input
          }
        });
      } else if (action === "connect-youversion") {
        stopAutoCycle();
        if (youversionBusy) return;
        if (!youversionConfig.enabled) {
          const redirectUri = window.location.origin;
          importFeedbackKind = "info";
          importFeedbackShowWorkbench = false;
          importFeedback = `Set YOUVERSION_APP_KEY on the server and register ${redirectUri} at platform.youversion.com to enable live OAuth import, or paste/upload an export below.`;
          withWasm(() => renderPortability());
          return;
        }
        youversionBusy = true;
        importFeedbackKind = "info";
        importFeedbackShowWorkbench = false;
        importFeedback =
          "Redirecting to YouVersion for one-time notes and highlights import… Interleaf only reads your data and discards the token immediately.";
        withWasm(() => renderPortability());
        void startYouVersionOAuthImport({
          redirectPath: "/",
          returnPath: "/landing",
          config: youversionConfig,
        }).then((res) => {
          if (!res.ok) {
            youversionBusy = false;
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            importFeedback = res.error ?? "Could not start YouVersion sign-in.";
            withWasm(() => renderPortability());
          }
        });
      } else if (action === "upload-import-file") {
        importFileInputEl.click();
      } else if (action === "reset-import-sample") {
        importFilename = activeImportSample.filename;
        importInputText = activeImportSample.content;
        importFeedback = "";
        importFeedbackKind = "info";
        importFeedbackShowWorkbench = false;
        importFeedbackActionHref = null;
        importFeedbackActionLabel = null;
        withWasm(() => renderPortability());
      } else if (action === "merge-into-demo") {
        stopAutoCycle();
        withWasm(() => {
          try {
            const extraTags = resolveLandingMergeTags();
            const converted = importToLeaf(importInputText, {
              format: "auto",
              filename: importFilename,
              by: "human:dylan",
              ...(extraTags.length > 0 ? { extraTags } : {}),
            });
            const merged = mergeLeafForSync(demoSource, converted.source, null);
            const added = merged.stats.keptRemote;
            const hasChanges = added > 0 || hasSemanticLeafChanges(demoSource, merged.merged);
            if (hasChanges) {
              demoSource = merged.merged;
            }
            qbTarget = "artifacts";
            qbScope = "";
            qbAuthor = "";
            qbTag = "";
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = true;
            importFeedback =
              added > 0
                ? `Merged ${added} ${added === 1 ? "artifact" : "artifacts"} from ${importFilename} into dylan-bible.leaf via Rust WASM mergeForSync.`
                : hasChanges
                  ? `Updated existing entries from ${importFilename} in dylan-bible.leaf.`
                  : "Those entries are already present in dylan-bible.leaf (zero duplicates added).";
            setStatus(importFeedback);
            renderWorkbench(true);
            renderPortability();
          } catch (err) {
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            importFeedback = err instanceof Error ? err.message : "Could not convert this snippet.";
            renderPortability();
          }
        });
      } else if (action === "view-imported-top") {
        document
          .getElementById("workbench")
          ?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
        qbTargetEl.focus();
      } else if (action === "dismiss-import-notice") {
        importFeedback = "";
        importFeedbackActionHref = null;
        importFeedbackActionLabel = null;
        withWasm(() => renderPortability());
      } else if (action === "dismiss-yv-review") {
        youversionReview = null;
        withWasm(() => renderPortability());
      } else if (action === "reset-anatomy-draft") {
        const active = SYNTAX_ANATOMY.find((item) => item.id === activeAnatomyId) ?? SYNTAX_ANATOMY[0];
        anatomyDraftText = active.sampleLine;
        withWasm(() => renderSyntaxAnatomy());
      } else if (action === "toggle-prov-demo") {
        provDemoVerified = !provDemoVerified;
        withWasm(() => renderProvenanceDemo());
      }
      return;
    }

    const applyRefBtn = target.closest<HTMLElement>("[data-apply-ref]");
    if (applyRefBtn?.dataset.applyRef) {
      anatomyDraftText = applyRefBtn.dataset.applyRef;
      const inp = anatomyDetailEl.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-anatomy-input]");
      if (inp) {
        inp.value = anatomyDraftText;
        inp.focus();
      }
      withWasm(() => updateAnatomyPreview());
      return;
    }

    const resRow = target.closest<HTMLElement>("[data-res-ref]");
    if (resRow?.dataset.resRef) {
      stopAutoCycle();
      const key = resRow.dataset.resKey ?? null;
      expandedResultKey = key && expandedResultKey === key ? null : key;
      activeRef = resRow.dataset.resRef;
      const ln = Number(resRow.dataset.resLine);
      activeSourceLine = Number.isFinite(ln) && ln > 0 ? ln : null;
      withWasm(() => renderWorkbench(true));
      return;
    }

    const anatomyBtn = target.closest<HTMLElement>("[data-anatomy-id]");
    if (anatomyBtn?.dataset.anatomyId) {
      activeAnatomyId = anatomyBtn.dataset.anatomyId;
      const active = SYNTAX_ANATOMY.find((item) => item.id === activeAnatomyId) ?? SYNTAX_ANATOMY[0];
      anatomyDraftText = active.sampleLine;
      withWasm(() => renderSyntaxAnatomy());
      return;
    }

    const yvTagBtn = target.closest<HTMLElement>("[data-yv-tag-mode]");
    if (
      yvTagBtn?.dataset.yvTagMode === "none" ||
      yvTagBtn?.dataset.yvTagMode === "youversion" ||
      yvTagBtn?.dataset.yvTagMode === "custom"
    ) {
      yvMergeTagMode = yvTagBtn.dataset.yvTagMode;
      withWasm(() => renderPortability());
      return;
    }

    const importTab = target.closest<HTMLElement>("[data-import-sample]");
    if (importTab?.dataset.importSample) {
      const sample = IMPORT_SAMPLES.find((s) => s.id === importTab.dataset.importSample);
      if (sample) {
        activeImportSample = sample;
        importFilename = sample.filename;
        importInputText = sample.content;
        importFeedback = "";
        importFeedbackActionHref = null;
        importFeedbackActionLabel = null;
        withWasm(() => renderPortability());
      }
      return;
    }

    const exportTab = target.closest<HTMLElement>("[data-export-mode]");
    if (exportTab?.dataset.exportMode === "leaf" || exportTab?.dataset.exportMode === "markdown") {
      exportViewMode = exportTab.dataset.exportMode;
      withWasm(() => renderPortability());
      return;
    }
  });

  container.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const target = ev.target as HTMLElement | null;
    const resRow = target?.closest<HTMLElement>("[data-res-ref]");
    if (resRow?.dataset.resRef) {
      ev.preventDefault();
      stopAutoCycle();
      const key = resRow.dataset.resKey ?? null;
      expandedResultKey = key && expandedResultKey === key ? null : key;
      activeRef = resRow.dataset.resRef;
      const ln = Number(resRow.dataset.resLine);
      activeSourceLine = Number.isFinite(ln) && ln > 0 ? ln : null;
      withWasm(() => renderWorkbench(true));
    }
  });

  const handleBlockChange = () => {
    stopAutoCycle();
    customQlQuery = null;
    expandedResultKey = null;
    qbTarget = qbTargetEl.value as typeof qbTarget;
    qbScope = qbScopeEl.value;
    qbAuthor = qbAuthorEl.value;
    qbTag = qbTagEl.value;
    withWasm(() => {
      const res = getCachedQuery(demoSource, composeQueryFromBlocks());
      if (res.ok && res.items[0]) {
        activeRef = res.items[0].ref;
        activeSourceLine = res.items[0].sourceLine ?? null;
      }
      renderDecades();
      renderWorkbench(true);
    });
  };

  qbTargetEl.addEventListener("change", handleBlockChange);
  qbScopeEl.addEventListener("change", handleBlockChange);
  qbAuthorEl.addEventListener("change", handleBlockChange);
  qbTagEl.addEventListener("change", handleBlockChange);

  qlInputEl.addEventListener("input", () => {
    stopAutoCycle();
    customQlQuery = qlInputEl.value;
    qlHighlightEl.innerHTML = renderHighlightedQueryHtml(qlInputEl.value);
    qlHighlightEl.scrollLeft = qlInputEl.scrollLeft;
    withWasm(() => {
      renderDecades();
      renderWorkbench(false);
    });
  });

  qlInputEl.addEventListener("scroll", () => {
    qlHighlightEl.scrollLeft = qlInputEl.scrollLeft;
  });

  anatomyDetailEl.addEventListener("input", (ev) => {
    const input = (ev.target as HTMLElement | null)?.closest<HTMLTextAreaElement>("[data-anatomy-input]");
    if (!input) return;
    anatomyDraftText = input.value;
    withWasm(() => updateAnatomyPreview());
  });

  anatomyDetailEl.addEventListener(
    "scroll",
    (ev) => {
      const input = (ev.target as HTMLElement | null)?.closest<HTMLTextAreaElement>("[data-anatomy-input]");
      if (!input) return;
      const hl = anatomyHighlightEl ?? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-highlight]");
      if (hl) {
        hl.scrollTop = input.scrollTop;
        hl.scrollLeft = input.scrollLeft;
      }
    },
    true,
  );

  importInputEl.addEventListener("input", () => {
    importInputText = importInputEl.value;
    importFeedback = "";
    importFeedbackActionHref = null;
    importFeedbackActionLabel = null;
    if (portInputWrapEl.dataset.hlLeaf === "true") {
      portInputHlEl.innerHTML = renderHighlightedScriptHtml(importInputText);
      portInputHlEl.scrollTop = importInputEl.scrollTop;
      portInputHlEl.scrollLeft = importInputEl.scrollLeft;
    }
    withWasm(() => renderPortability());
  });

  importInputEl.addEventListener("scroll", () => {
    if (portInputWrapEl.dataset.hlLeaf === "true") {
      portInputHlEl.scrollTop = importInputEl.scrollTop;
      portInputHlEl.scrollLeft = importInputEl.scrollLeft;
    }
  });

  const loadUploadedFile = (file: File): void => {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".png") || lower.endsWith(".pdf") || lower.endsWith(".epub")) {
      void file.arrayBuffer().then((buf) => {
        withWasm(() => {
          const extracted = extractLeafFromContainer(new Uint8Array(buf));
          if (extracted.ok && extracted.leaf) {
            importFilename = extracted.filename || file.name.replace(/\.(?:png|pdf|epub)$/i, ".leaf");
            importInputText = extracted.leaf;
            importFeedback = "";
            importFeedbackActionHref = null;
            importFeedbackActionLabel = null;
            renderPortability();
            return;
          }
          importFeedbackKind = "info";
          importFeedbackShowWorkbench = false;
          if (lower.endsWith(".epub")) {
            importFeedbackActionHref = null;
            importFeedbackActionLabel = null;
            importFeedback = `${file.name} contained no recognizable Scripture citations to anchor in .leaf.`;
          } else if (lower.endsWith(".pdf")) {
            importFeedbackActionHref = null;
            importFeedbackActionLabel = null;
            importFeedback = `${file.name} has no embedded Interleaf .leaf data. Drop stamped Interleaf PDFs here, or export notes as .leaf, Markdown, CSV, or plain text.`;
          } else {
            importFeedbackActionHref = "https://capture.interleaf.bible";
            importFeedbackActionLabel = "Open Capture";
            importFeedback = `${file.name} has no embedded .leaf metadata — open Capture to transcribe handwritten notes verbatim into .leaf.`;
          }
          renderPortability();
        });
      });
      return;
    }
    if (/\.(note|mark|rmdoc|jpe?g|webp)$/i.test(file.name)) {
      importFeedbackKind = "info";
      importFeedbackShowWorkbench = false;
      importFeedbackActionHref = "https://capture.interleaf.bible";
      importFeedbackActionLabel = "Open Capture";
      importFeedback = `${file.name} needs handwritten ink or scan decoding — open Capture to convert it verbatim into .leaf.`;
      withWasm(() => renderPortability());
      return;
    }
    void file.text().then((text) => {
      importFilename = file.name;
      importInputText = text;
      importFeedback = "";
      importFeedbackActionHref = null;
      importFeedbackActionLabel = null;
      withWasm(() => renderPortability());
    });
  };

  importFileInputEl.addEventListener("change", () => {
    const file = importFileInputEl.files?.[0];
    if (file) loadUploadedFile(file);
    importFileInputEl.value = "";
  });

  importInputEl.addEventListener("dragover", (ev) => {
    ev.preventDefault();
  });

  importInputEl.addEventListener("drop", (ev) => {
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    ev.preventDefault();
    loadUploadedFile(file);
  });

  // Smooth in-page anchor links (#integrate, #provenance, #syntax, #portability, #ecosystem)
  container.addEventListener("click", (ev) => {
    const link = (ev.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const hash = link.getAttribute("href");
    if (!hash || hash === "#") return;
    const targetEl = container.querySelector<HTMLElement>(hash);
    if (!targetEl) return;
    ev.preventDefault();
    targetEl.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  });

  composerEl.addEventListener("submit", (ev) => {
    ev.preventDefault();
    stopAutoCycle();
    withWasm(() => {
      const canonicalRef = resolveCanonicalRef(composeRefEl.value);
      const body = composeBodyEl.value.trim();
      const tag = composeTagEl.value.trim();
      if (!canonicalRef) {
        composerError = "Could not recognize that verse reference. Try Romans 8:1-2 or John 3:16.";
        renderComposerUi();
        composeRefEl.focus();
        return;
      }
      if (!body) {
        composerError = "Enter a margin note before saving.";
        renderComposerUi();
        composeBodyEl.focus();
        return;
      }

      const stmt = formatNoteStatement(body, tag);
      demoSource = insertIntoRefBlock(demoSource, canonicalRef, stmt);
      activeRef = canonicalRef;
      qbTarget = "notes";
      qbScope = "";
      qbAuthor = "";
      qbTag = "";
      activeSourceLine = findLineMatching(stmt.trim());
      expandedResultKey = activeSourceLine ? `note:${activeSourceLine}` : null;
      composerError = null;
      composerOpen = false;
      composeBodyEl.value = "";
      composeTagEl.value = "";

      setStatus(`Added note on ${humanRefLabel(canonicalRef)} to local .leaf specimen.`);
      renderComposerUi();
      renderWorkbench(true);
    });
  });

  yvReviewEl.addEventListener("input", (ev) => {
    const inp = (ev.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-yv-custom-tag]");
    if (inp) yvMergeCustomTag = inp.value;
  });

  function focusPortabilitySection(instant = false): void {
    document
      .getElementById("portability")
      ?.scrollIntoView({ behavior: instant || prefersReducedMotion ? "auto" : "smooth", block: "start" });
  }

  async function initYouVersionImport(): Promise<void> {
    const cb = inspectYouVersionOAuthCallback(window.location.search);
    if (cb.kind === "hop1_redirect") {
      window.location.assign(cb.url);
      return;
    }

    if (cb.kind === "error" || cb.kind === "ready") {
      const cleanUrl = stripYouVersionCallbackParams(
        window.location.pathname,
        window.location.search,
        "#portability",
      );
      try {
        window.history.replaceState(null, "", cleanUrl);
      } catch {
        // Ignore history restrictions
      }
      stopAutoCycle();
      const yvSample = IMPORT_SAMPLES.find((s) => s.id === "youversion");
      if (yvSample) activeImportSample = yvSample;

      if (cb.kind === "error") {
        youversionReview = {
          kind: "error",
          headline: cb.message,
          details: ["No YouVersion data was imported and no token was stored."],
          warnings: [],
          parsedSummary: null,
          savedLeafName: null,
          hasArtifacts: false,
        };
        importFeedback = "";
        renderPortability();
        focusPortabilitySection(true);
        window.requestAnimationFrame(() => focusPortabilitySection(true));
      } else {
        youversionBusy = true;
        youversionReview = {
          kind: "busy",
          headline: "Reading your notes and highlights from YouVersion…",
          details: [
            "Exchanging one-time PKCE authorization code with YouVersion.",
            "Paging /v1/notes and checking /v1/highlights across noted chapters.",
            "Access token will be discarded immediately on completion.",
          ],
          warnings: [],
          parsedSummary: null,
          savedLeafName: null,
          hasArtifacts: false,
        };
        importFeedback = "";
        renderPortability();
        focusPortabilitySection(true);
        window.requestAnimationFrame(() => focusPortabilitySection(true));

        const res = await completeYouVersionImport({
          code: cb.code,
          codeVerifier: cb.codeVerifier,
          redirectUri: cb.redirectUri,
          grantedPermissions: cb.grantedPermissions,
        });
        youversionBusy = false;

        if (!res.ok) {
          youversionReview = {
            kind: "error",
            headline: res.error,
            details: ["No token was stored. You can retry YouVersion OAuth or paste/upload an export below."],
            warnings: [],
            parsedSummary: null,
            savedLeafName: null,
            hasArtifacts: false,
          };
          renderPortability();
          focusPortabilitySection(true);
        } else {
          const data = res.data;
          const summary = summarizeYouVersionImport(data);
          if (data.notes.length > 0 || data.highlights.length > 0) {
            importFilename = "youversion-account.json";
            importInputText = formatYouVersionImportJson(data);
            let parsedSummary: string | null = null;
            let savedLeafName: string | null = null;
            let hasArtifacts = false;
            try {
              const converted = importToLeaf(importInputText, {
                format: "auto",
                filename: importFilename,
                by: "human:dylan",
              });
              const total =
                converted.importedMarks +
                converted.importedNotes +
                converted.importedXrefs +
                converted.importedReads;
              hasArtifacts = total > 0;
              if (hasArtifacts) {
                try {
                  savedLeafName = await saveSeparateLeafLayerToIdb("youversion.leaf", converted.source);
                } catch {
                  savedLeafName = "youversion.leaf";
                }
              }
              const marksLbl = `${converted.importedMarks} ${converted.importedMarks === 1 ? "highlight" : "highlights"}`;
              const notesLbl = `${converted.importedNotes} ${converted.importedNotes === 1 ? "note" : "notes"}`;
              const skippedPart = converted.skipped > 0 ? ` · ${converted.skipped} skipped` : "";
              parsedSummary = hasArtifacts
                ? `Saved locally as ${savedLeafName ?? "youversion.leaf"} (${marksLbl} · ${notesLbl}${skippedPart}). Open it in the Reference Reader or download below.`
                : `Parsed into .leaf: ${marksLbl} · ${notesLbl}${skippedPart}.`;
            } catch {
              parsedSummary = "Fetched YouVersion JSON into the converter below.";
            }
            youversionReview = {
              kind: hasArtifacts ? "ready" : "empty",
              headline: summary.headline,
              details: summary.details,
              warnings: summary.warnings,
              parsedSummary,
              savedLeafName,
              hasArtifacts,
            };
          } else {
            youversionReview = {
              kind: "empty",
              headline: summary.headline,
              details: summary.details,
              warnings: summary.warnings,
              parsedSummary: "Parsed into .leaf: 0 highlights · 0 notes (nothing to import yet).",
              savedLeafName: null,
              hasArtifacts: false,
            };
          }
          renderPortability();
          focusPortabilitySection(true);
          window.requestAnimationFrame(() => focusPortabilitySection(true));
        }
      }
    }

    const cfg = await fetchYouVersionConfig();
    youversionConfig = cfg;
    renderPortability();
  }

  if (hydratedFromSsr) {
    if (prefersReducedMotion) {
      for (let i = 0; i < railBtnEls.length; i++) {
        railBtnEls[i].dataset.auto = "false";
      }
    }
    startAutoCycle();
    withWasm(() => {
      void initYouVersionImport();
    });
  } else {
    renderComposerUi();
    renderDecades();
    renderWorkbench();
    renderSdkPanel();
    renderProvenanceDemo();
    renderSyntaxAnatomy();
    renderPortability();
    startAutoCycle();
    void initYouVersionImport();
  }

  return {
    pause() {
      if (autoCycleTimer !== null) {
        window.clearInterval(autoCycleTimer);
        autoCycleTimer = null;
      }
    },
    resume() {
      document.title = LANDING_TITLE;
      document.documentElement.classList.remove("theme-ink");
      startAutoCycle();
    },
  };
}
