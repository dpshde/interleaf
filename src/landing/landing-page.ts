import { autocompletePassage, findAnyPassage } from "grab-bcv";
import {
  exchangeAccountOAuthCode,
  liveAccountClient,
  loadSavedAccountGrant,
  startAccountOAuthSignIn,
  type AccountGrant,
  type AccountSyncStatus,
} from "../core/account-sync";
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
import { engMaxVerse, findPhraseSpan, initInterleafWasm, isWasmReady } from "../core/wasm-bridge";
import { hasSemanticLeafChanges, normalizeTag } from "../core/workspace";
import {
  bookDisplayName,
  fetchLibraryCatalog,
  fetchLibraryLeafSource,
  formatCompactLicense,
  formatLibraryBytes,
  formatLibraryCounts,
  FULL_PACK_BOOK_CODE,
  fullWorkOptionLabel,
  LIBRARY_CATEGORIES,
  orderedPackBookCodes,
  pickDefaultBookForPack,
  resolveLibraryUrl,
  resolvePackSelection,
  type LibraryCatalog,
  type LibraryCategory,
} from "../core/leaf-library";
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
  buildAnatomyListHtml,
  buildDecadeRailHtml,
  buildGuestAccountBarHtml,
  buildImportTabsHtml,
  buildQueryTabsHtml,
  buildTimelineDetailHtml,
  buildTimelineStepsHtml,
  buildVerseStageHtml,
  escapeHtml,
  formatEmbedHtmlSnippet,
  formatRichNoteText,
  renderChevronSvg,
  renderDownloadIconSvg,
  renderHighlightedEmbedHtmlSnippet,
  renderHighlightedLine,
  renderHighlightedQueryHtml,
  renderHighlightedTokens,
  renderInlineArrowSvg,
  renderLandingShellHtml,
  renderResultDetailHtml,
  renderResultSummaryHtml,
} from "./landing-markup";
import {
  DECADE_FOLDS,
  EMBED_BSB_SEED,
  EMBED_SAMPLE_LEAF,
  ILLUSTRATIVE_LEAF_SOURCE,
  IMPORT_SAMPLES,
  QUERY_PRESETS,
  SYNTAX_ANATOMY,
  VERSE_SNIPPETS,
  type ImportSample,
} from "./sample-data";
import { lookupSeededBsbPassage } from "../../scripts/docs-bsb.mjs";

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

const PENDING_NOTE_STORAGE_KEY = "interleaf.landing.pending_note.v1";
const PENDING_IMPORT_STORAGE_KEY = "interleaf.landing.pending_import.v1";

interface PendingDraftNote {
  readonly ref: string;
  readonly body: string;
  readonly tag: string;
}

interface PendingImportPayload {
  readonly leafSource: string;
  readonly filename: string;
}

function userHandleFor(grant: AccountGrant | null): string {
  if (!grant) return "human:dylan";
  const slug = grant.userName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "reader";
  return `human:${slug}`;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeStarterPersonalLeaf(userName: string): string {
  const slug = userName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "reader";
  return `title "${userName}'s Study Bible"\nv11n eng\nby human:${slug}\ndate ${todayIsoDate()}\n`;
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
  document.title = "Interleaf | Digital notes you can pass on";
  document.documentElement.classList.remove("theme-ink");
  document.documentElement.classList.add("il-landing-snap", "il-landing-snap-ready");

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
  let personalSource: string | null = null;
  let accountGrant: AccountGrant | null = loadSavedAccountGrant();
  let accountStatus: AccountSyncStatus = accountGrant ? "connecting" : "disconnected";
  let sourceMode: "demo" | "personal" = accountGrant ? "personal" : "demo";
  let authError: string | null = null;
  let createGuideOpen = false;
  let composerOpen = false;
  let composerError: string | null = null;
  let guestSavedNotice = false;

  const getActiveSource = (): string => {
    if (sourceMode === "personal" && accountGrant) {
      return personalSource ?? makeStarterPersonalLeaf(accountGrant.userName);
    }
    return demoSource;
  };

  const setActiveSource = (next: string, syncRemote = false): void => {
    if (sourceMode === "personal" && accountGrant) {
      personalSource = next;
      if (syncRemote) {
        liveAccountClient.sendEdit(next);
      }
    } else {
      demoSource = next;
    }
  };

  let activeFoldIndex = 3; // 04 · 2026
  let autoCycleEnabled = !prefersReducedMotion && !accountGrant;
  let autoCycleTimer: number | null = null;

  // Building-block query state (zero syntax errors possible) + optional expandable raw QL override
  let qbTarget: "notes" | "marks" | "artifacts" | "chains" | "reads" = "notes";
  let qbScope: string = accountGrant ? "" : "ROM";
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
  let activeAnatomyId = SYNTAX_ANATOMY[0].id;
  let anatomyDraftText = SYNTAX_ANATOMY[0].sampleLine;
  let activeRecipeId: string = QUERY_PRESETS[0].id;
  let provDemoVerified = false;

  let activeImportSample: ImportSample = IMPORT_SAMPLES[0];
  let embedLeafSource = EMBED_SAMPLE_LEAF;
  let embedHydrated = false;
  let embedHydrating = false;
  let importFilename = activeImportSample.filename;
  let importInputText = activeImportSample.content;
  let exportViewMode: "leaf" | "markdown" = "leaf";
  let importFeedback = "";
  let importFeedbackKind: "info" | "error" = "info";
  let importFeedbackShowWorkbench = false;
  let importFeedbackActionHref: string | null = null;
  let importFeedbackActionLabel: string | null = null;

  interface BrowserSpeechRecognitionEvent {
    readonly results: {
      readonly length: number;
      [index: number]: {
        readonly isFinal: boolean;
        readonly 0?: { readonly transcript?: string };
      };
    };
  }
  interface BrowserSpeechRecognition {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
    onerror: ((ev: { readonly error?: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
  }
  let captureRec: BrowserSpeechRecognition | null = null;
  let captureRecording = false;
  let captureBaseText = "";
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
  let copyFeedback = "";
  let libraryCatalog: LibraryCatalog | null = null;
  let libraryError: string | null = null;
  let libraryCategory: "all" | LibraryCategory = "all";
  let libraryBusyKey: string | null = null;
  const librarySelectedBook = new Map<string, string>();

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
  const createGuideEl = container.querySelector<HTMLElement>("[data-create-guide]")!;
  const composerEl = container.querySelector<HTMLFormElement>("[data-note-composer]")!;
  const composerTitleEl = container.querySelector<HTMLElement>("[data-composer-title]")!;
  const composeRefEl = container.querySelector<HTMLInputElement>("[data-compose-ref]")!;
  const composeTagEl = container.querySelector<HTMLInputElement>("[data-compose-tag]")!;
  const composeBodyEl = container.querySelector<HTMLInputElement>("[data-compose-body]")!;
  const composerErrorEl = container.querySelector<HTMLElement>("[data-composer-error]")!;
  const authNoticeEl = container.querySelector<HTMLElement>("[data-auth-notice]")!;
  const fileMetaEl = container.querySelector<HTMLElement>("[data-file-meta]")!;
  const qbTargetEl = container.querySelector<HTMLSelectElement>("[data-qb-target]")!;
  const qbScopeEl = container.querySelector<HTMLSelectElement>("[data-qb-scope]")!;
  const qbAuthorEl = container.querySelector<HTMLSelectElement>("[data-qb-author]")!;
  const qbTagEl = container.querySelector<HTMLSelectElement>("[data-qb-tag]")!;
  const qlToggleBtnEl = container.querySelector<HTMLButtonElement>('[data-action="toggle-ql-editor"]')!;
  const qlEditorEl = container.querySelector<HTMLElement>("[data-ql-editor]")!;
  const qlInputEl = container.querySelector<HTMLInputElement>("[data-ql-input]")!;
  const queryCountEl = container.querySelector<HTMLElement>("[data-query-count]")!;
  const verseStageEl = container.querySelector<HTMLElement>("[data-verse-stage]")!;
  const resultsListEl = container.querySelector<HTMLElement>("[data-results-list]")!;
  const scriptCodeEl = container.querySelector<HTMLElement>("[data-script-code]")!;
  const copyStatusEl = container.querySelector<HTMLElement>("[data-copy-status]")!;
  const timelineStepsEl = container.querySelector<HTMLElement>("[data-timeline-steps]")!;
  const timelineDetailEl = container.querySelector<HTMLElement>("[data-timeline-detail]")!;
  const anatomyListEl = container.querySelector<HTMLElement>("[data-anatomy-list]")!;
  const anatomyDetailEl = container.querySelector<HTMLElement>("[data-anatomy-detail]")!;
  const queryRecipesEl = container.querySelector<HTMLElement>("[data-query-recipes]")!;
  const importTabsEl = container.querySelector<HTMLElement>("[data-import-tabs]")!;
  const importFilenameEl = container.querySelector<HTMLElement>("[data-import-filename]")!;
  const captureMicBtnEl = container.querySelector<HTMLButtonElement>("[data-capture-mic-btn]")!;
  const captureMicLabelEl = container.querySelector<HTMLElement>("[data-capture-mic-label]")!;
  const importHintEl = container.querySelector<HTMLElement>("[data-import-hint]");
  const yvConnectBtnEl = container.querySelector<HTMLButtonElement>("[data-yv-connect-btn]")!;
  const yvConnectLabelEl = container.querySelector<HTMLElement>("[data-yv-connect-label]")!;
  const importFileInputEl = container.querySelector<HTMLInputElement>("[data-import-file-input]")!;
  const importInputEl = container.querySelector<HTMLTextAreaElement>("[data-import-input]")!;
  const exportFilenameEl = container.querySelector<HTMLElement>("[data-export-filename]")!;
  const portOutputEl = container.querySelector<HTMLElement>("[data-port-output]")!;
  const portStatsEl = container.querySelector<HTMLElement>("[data-port-stats]")!;
  const embedSectionEl = container.querySelector<HTMLElement>("[data-embed-section]");
  const embedSnippetEl = container.querySelector<HTMLElement>("[data-embed-snippet]");
  const embedCopyBtnEl = container.querySelector<HTMLButtonElement>('[data-action="copy-embed-snippet"]');
  const embedWidgetEl = container.querySelector<HTMLElement & { leafSource?: string; editable?: boolean }>("[data-embed-widget]");
  const portNoticeEl = container.querySelector<HTMLElement>("[data-port-notice]")!;
  const yvReviewEl = container.querySelector<HTMLElement>("[data-yv-review]")!;
  const libraryTabsEl = container.querySelector<HTMLElement>("[data-library-tabs]");
  const libraryListEl = container.querySelector<HTMLElement>("[data-library-list]");
  const libraryFootEl = container.querySelector<HTMLElement>("[data-library-foot]");
  const provSpecimenEl = container.querySelector<HTMLElement>("[data-prov-specimen]")!;

  // --- Hot-path caches & surgical DOM handles (< 1ms renders) ---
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

  const demoLines = ILLUSTRATIVE_LEAF_SOURCE.split("\n");
  let demoLineByMatch: Map<string, string> | null = null;
  function getDemoLineHtml(match: string): string {
    if (!demoLineByMatch) {
      demoLineByMatch = new Map<string, string>();
      for (const fold of DECADE_FOLDS) {
        const line = demoLines.find((l) => l.includes(fold.highlightLineMatch));
        if (line) demoLineByMatch.set(fold.highlightLineMatch, renderHighlightedLine(line.trim()));
      }
    }
    return demoLineByMatch.get(match) ?? "";
  }

  let lastAccountIdentity = "";
  let railBtnEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(railEl.querySelectorAll<HTMLButtonElement>(".il-decade-btn"))
    : [];
  let stepCellEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(timelineStepsEl.querySelectorAll<HTMLButtonElement>(".il-step-cell"))
    : [];
  let lastDetailFoldIndex = hydratedFromSsr ? activeFoldIndex : -1;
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

  let anatomyRowEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(anatomyListEl.querySelectorAll<HTMLButtonElement>(".il-anatomy-row"))
    : [];
  let anatomyInitialized = hydratedFromSsr;
  let anatomyInputWrapEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-input-wrap]")
    : null;
  let anatomyAfterEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-after]")
    : null;
  let anatomyLiveTagEl: HTMLElement | null = hydratedFromSsr
    ? anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-live-tag]")
    : null;
  let lastAnatomyInputKind: "single" | "multi" | null = hydratedFromSsr
    ? (SYNTAX_ANATOMY[0].sampleLine.includes("\n") ? "multi" : "single")
    : null;

  let queryPanelInitialized = hydratedFromSsr;
  let queryTabEls: HTMLButtonElement[] = hydratedFromSsr
    ? Array.from(queryRecipesEl.querySelectorAll<HTMLButtonElement>(".il-qtab-btn"))
    : [];
  let queryMetaEl: HTMLElement | null = hydratedFromSsr
    ? queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-meta]")
    : null;
  let queryExprCodeEl: HTMLElement | null = hydratedFromSsr
    ? queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-expr]")
    : null;
  let queryOpenBtnEl: HTMLButtonElement | null = hydratedFromSsr
    ? queryRecipesEl.querySelector<HTMLButtonElement>("[data-qpanel-open]")
    : null;
  let queryCaptionEl: HTMLElement | null = hydratedFromSsr
    ? queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-caption]")
    : null;
  let queryHitsEl: HTMLElement | null = hydratedFromSsr
    ? queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-hits]")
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
    copyFeedback = msg;
    copyStatusEl.textContent = copyFeedback;
    copyStatusEl.hidden = !copyFeedback;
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
    const lines = getActiveSource().split("\n");
    const idx = lines.findIndex((l) => l.includes(needle));
    return idx >= 0 ? idx + 1 : null;
  }

  function hasHighlightOnRom81(): boolean {
    return getActiveSource().includes('mark blue "no condemnation"');
  }

  function toggleRom81Highlight(): void {
    const current = getActiveSource();
    if (hasHighlightOnRom81()) {
      setActiveSource(
        current.replace(/^  mark blue "no condemnation" #justification \[date 1998-04-12, tr BSB\]\n/m, ""),
        true,
      );
      activeSourceLine = findLineMatching("@ROM.8.1-2");
    } else {
      setActiveSource(
        current.replace(
          "@ROM.8.1-2\n",
          '@ROM.8.1-2\n  mark blue "no condemnation" #justification [date 1998-04-12, tr BSB]\n',
        ),
        true,
      );
      activeSourceLine = findLineMatching('mark blue "no condemnation"');
    }
    renderWorkbench(true);
  }

  function verifyAiArtifact(doc: ParsedDocument, targetLine?: number | null): void {
    const aiArt =
      (targetLine
        ? doc.artifacts.find((a) => a.line === targetLine && a.blame.actorKind === "ai" && a.blame.status === "proposed")
        : null) ?? doc.artifacts.find((a) => a.blame.actorKind === "ai" && a.blame.status === "proposed");
    if (!aiArt) return;
    const verifier = accountGrant
      ? `human:${accountGrant.userName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "reader"}`
      : "human:dylan";
    setActiveSource(verifyLineInSource(getActiveSource(), aiArt.line, verifier), true);
    activeSourceLine = aiArt.line;
    setStatus(`Stamped verified ${verifier} — AI attribution preserved.`);
    renderWorkbench(true);
  }

  function renderAccountUi(): void {
    if (accountGrant) {
      const statusText =
        accountStatus === "connected"
          ? "Live sync"
          : accountStatus === "reconnecting"
            ? "Reconnecting"
            : "Connecting";
      accountBarEl.innerHTML = `
        <div class="il-account-left">
          <span class="il-sync-pill">
            <span class="il-sync-dot" data-state="${accountStatus}" aria-hidden="true"></span>
            <span>${escapeHtml(accountGrant.userName)}</span>
          </span>
          <span class="il-account-status-lbl">${statusText}</span>
          <button type="button" class="il-bar-btn" data-action="mode-personal" data-active="${sourceMode === "personal" ? "true" : "false"}">My .leaf</button>
          <button type="button" class="il-bar-btn" data-action="mode-demo" data-active="${sourceMode === "demo" ? "true" : "false"}">Demo</button>
        </div>
        <div class="il-account-actions">
          <button type="button" class="il-bar-btn il-bar-btn--ghost" data-action="rb-signout">Sign out</button>
          <button type="button" class="il-btn-compose" data-action="toggle-composer">+ Note</button>
        </div>
      `;
    } else {
      accountBarEl.innerHTML = buildGuestAccountBarHtml();
    }

    createGuideEl.hidden = !createGuideOpen || Boolean(accountGrant);
    composerEl.hidden = !composerOpen;
    composerTitleEl.textContent =
      accountGrant && sourceMode === "personal"
        ? `Add a live note to ${accountGrant.userName}'s .leaf`
        : "Add a margin note (saves live to .leaf)";

    if (composerError) {
      composerErrorEl.hidden = false;
      composerErrorEl.textContent = composerError;
    } else {
      composerErrorEl.hidden = true;
      composerErrorEl.textContent = "";
    }

    if (authError) {
      authNoticeEl.hidden = false;
      authNoticeEl.dataset.kind = "error";
      authNoticeEl.innerHTML = `<span>${escapeHtml(authError)}</span><button type="button" class="il-link-btn" data-action="dismiss-notice">Dismiss</button>`;
    } else if (guestSavedNotice && !accountGrant) {
      authNoticeEl.hidden = false;
      authNoticeEl.dataset.kind = "info";
      authNoticeEl.innerHTML = `
        <span>Added to your local .leaf preview. Sign in or create a route.bible account to sync it live.</span>
        <span class="il-account-actions">
          <button type="button" class="il-link-btn" data-action="open-create-guide">Create account</button>
          <button type="button" class="il-link-btn" data-action="rb-oauth">Sign in</button>
        </span>
      `;
    } else {
      authNoticeEl.hidden = true;
      authNoticeEl.innerHTML = "";
    }

    if (accountGrant && sourceMode === "personal") {
      fileMetaEl.innerHTML = `<strong>personal.leaf</strong><span>${escapeHtml(accountGrant.userName)} · live sync</span>`;
    } else {
      fileMetaEl.innerHTML = `<strong>dylan-bible.leaf</strong><span>Illustrative 60-yr file</span>`;
    }
    const nextIdentity = accountGrant ? `${accountGrant.userName}` : "";
    if (nextIdentity !== lastAccountIdentity) {
      lastAccountIdentity = nextIdentity;
      renderPortability();
      renderProvenanceDemo();
    }
  }

  function applyPendingDraftIfAny(): void {
    if (!accountGrant) return;
    let rawNote: string | null = null;
    let rawImport: string | null = null;
    try {
      rawNote = window.sessionStorage.getItem(PENDING_NOTE_STORAGE_KEY);
      if (rawNote) window.sessionStorage.removeItem(PENDING_NOTE_STORAGE_KEY);
      rawImport = window.sessionStorage.getItem(PENDING_IMPORT_STORAGE_KEY);
      if (rawImport) window.sessionStorage.removeItem(PENDING_IMPORT_STORAGE_KEY);
    } catch {
      rawNote = null;
      rawImport = null;
    }

    if (rawNote) {
      try {
        const draft = JSON.parse(rawNote) as Partial<PendingDraftNote>;
        if (draft.ref && draft.body) {
          const stmt = formatNoteStatement(draft.body, draft.tag ?? "");
          const current = personalSource ?? makeStarterPersonalLeaf(accountGrant.userName);
          const next = insertIntoRefBlock(current, draft.ref, stmt);
          personalSource = next;
          sourceMode = "personal";
          activeRef = draft.ref;
          qbTarget = "notes";
          qbScope = "";
          qbAuthor = "";
          qbTag = "";
          activeSourceLine = findLineMatching(stmt.trim());
          liveAccountClient.sendEdit(next);
          setStatus(`Synced your note on ${humanRefLabel(draft.ref)} to route.bible.`);
          renderAccountUi();
          renderWorkbench(true);
        }
      } catch {
        // Ignore malformed draft
      }
    }

    if (rawImport) {
      try {
        const pending = JSON.parse(rawImport) as Partial<PendingImportPayload>;
        if (pending.leafSource) {
          const current = personalSource ?? makeStarterPersonalLeaf(accountGrant.userName);
          const merged = mergeLeafForSync(current, pending.leafSource, null);
          const added = merged.stats.keptRemote;
          const hasChanges = added > 0 || hasSemanticLeafChanges(current, merged.merged);
          personalSource = hasChanges ? merged.merged : current;
          sourceMode = "personal";
          qbTarget = "artifacts";
          qbScope = "";
          qbAuthor = "";
          qbTag = "";
          if (hasChanges) {
            liveAccountClient.sendEdit(merged.merged);
          }
          importFeedbackKind = "info";
          importFeedbackShowWorkbench = true;
          importFeedback =
            added > 0
              ? `Imported ${added} ${added === 1 ? "artifact" : "artifacts"} from ${pending.filename || "export"} into ${accountGrant.userName}'s route.bible .leaf.`
              : hasChanges
                ? `Updated existing entries from ${pending.filename || "export"} in ${accountGrant.userName}'s route.bible .leaf.`
                : `Those entries are already in ${accountGrant.userName}'s .leaf.`;
          setStatus(importFeedback);
          renderAccountUi();
          renderWorkbench(true);
          renderPortability();
        }
      } catch {
        // Ignore malformed import
      }
    }
  }

  function connectAccount(grant: AccountGrant): void {
    accountGrant = grant;
    sourceMode = "personal";
    createGuideOpen = false;
    guestSavedNotice = false;
    stopAutoCycle();
    renderAccountUi();
    liveAccountClient.connect(grant, personalSource);
  }

  liveAccountClient.subscribe((ev) => {
    if (ev.type === "status" && ev.status) {
      accountStatus = ev.status;
      if (accountGrant && ev.userName && ev.userName !== accountGrant.userName) {
        accountGrant = { ...accountGrant, userName: ev.userName };
      }
      renderAccountUi();
    } else if ((ev.type === "snapshot" || ev.type === "sync_update") && typeof ev.source === "string") {
      personalSource = ev.source;
      if (accountGrant && ev.userName && ev.userName !== accountGrant.userName) {
        accountGrant = { ...accountGrant, userName: ev.userName };
      }
      if (ev.type === "snapshot") {
        applyPendingDraftIfAny();
      }
      renderAccountUi();
      renderWorkbench(false);
    } else if (ev.type === "error" && ev.error) {
      authError = ev.error;
      renderAccountUi();
    }
  });

  async function initAccountSession(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const isRbAuth = params.get("rb_auth") === "1";
    const code = params.get("code");
    const state = params.get("state");
    const err = params.get("error");
    const errDesc = params.get("error_description");

    if (isRbAuth && (code || err)) {
      params.delete("rb_auth");
      params.delete("code");
      params.delete("state");
      params.delete("error");
      params.delete("error_description");
      const nextSearch = params.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
      try {
        window.history.replaceState(null, "", cleanUrl);
      } catch {
        // Ignore history restrictions
      }

      if (err) {
        authError = errDesc || "route.bible sign-in was cancelled.";
        renderAccountUi();
        return;
      }
      if (code) {
        const exchanged = await exchangeAccountOAuthCode(code, state);
        if (exchanged.ok && exchanged.grant) {
          authError = null;
          setStatus(`Signed in as ${exchanged.grant.userName}.`);
          connectAccount(exchanged.grant);
          renderWorkbench(false);
        } else {
          authError = exchanged.error || "Could not complete route.bible sign-in.";
          renderAccountUi();
        }
        return;
      }
    }

    if (accountGrant) {
      connectAccount(accountGrant);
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
    if (sourceMode !== "demo") {
      sourceMode = "demo";
      renderAccountUi();
    }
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
    const current = DECADE_FOLDS[activeFoldIndex] ?? DECADE_FOLDS[3];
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

    if (stepCellEls.length === 0) {
      timelineStepsEl.innerHTML = buildTimelineStepsHtml(activeFoldIndex);
      stepCellEls = Array.from(timelineStepsEl.querySelectorAll<HTMLButtonElement>(".il-step-cell"));
    } else {
      for (let i = 0; i < stepCellEls.length; i++) {
        const btn = stepCellEls[i];
        const pressed = i === activeFoldIndex ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
      }
    }

    if (lastDetailFoldIndex !== activeFoldIndex) {
      lastDetailFoldIndex = activeFoldIndex;
      const highlightedSnippet = getDemoLineHtml(current.highlightLineMatch);
      timelineDetailEl.innerHTML = buildTimelineDetailHtml(current, highlightedSnippet);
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
  }

  function renderWorkbench(shouldScrollScript = false): void {
    const activeSource = getActiveSource();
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
      resultsListEl.innerHTML = `<div class="il-query-error">${
        sourceMode === "personal"
          ? "No notes match these filters yet—click + Note below or switch a block to Anywhere."
          : "No entries match this exact combination—try switching Passage to Anywhere or Tag to Any tag."
      }</div>`;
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

    // Surgical .leaf code update: rebuild tokenized DOM only when source text actually changes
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
    const wrapped =
      trimmed.startsWith("@") || /^(chain|rule)\s+/.test(trimmed)
        ? `by human:dylan\nv11n eng\n${raw}`
        : `by human:dylan\nv11n eng\n@ROM.8.1-2\n  ${trimmed}`;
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
            ${snippet ? `<p class="il-after-verse">${escapeHtml(snippet.text)}</p>` : `<p class="il-after-meta">Validated offline across 1,189 chapters (v11n eng).</p>`}
          `,
        };
      }
      return { ok: false, html: renderSyntaxNudgeHtml(raw, "anchor") };
    }

    return { ok: true, html: `<div class="il-after-meta">Valid .leaf line</div>` };
  }

  function updateAnatomyPreview(): void {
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

    const wantKind: "single" | "multi" = active.sampleLine.includes("\n") ? "multi" : "single";
    if (!anatomyInitialized) {
      anatomyInitialized = true;
      anatomyDetailEl.innerHTML = `
        <div class="il-anatomy-stage">
          <div class="il-anatomy-stage-head">
            <span>.leaf source</span>
            <button type="button" class="il-link-btn" data-action="reset-anatomy-draft">Reset</button>
          </div>
          <div class="il-anatomy-stage-body" data-anatomy-input-wrap></div>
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
      anatomyAfterEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-after]");
      anatomyLiveTagEl = anatomyDetailEl.querySelector<HTMLElement>("[data-anatomy-live-tag]");
    }

    if (anatomyInputWrapEl) {
      if (lastAnatomyInputKind !== wantKind) {
        lastAnatomyInputKind = wantKind;
        anatomyInputWrapEl.innerHTML =
          wantKind === "multi"
            ? `<textarea class="il-anatomy-input" aria-label="Editable .leaf syntax example" spellcheck="false" rows="3" data-anatomy-input></textarea>`
            : `<input type="text" class="il-anatomy-input il-anatomy-input--single" aria-label="Editable .leaf syntax line" spellcheck="false" data-anatomy-input />`;
      }
      const inp = anatomyInputWrapEl.firstElementChild as HTMLInputElement | HTMLTextAreaElement | null;
      if (inp && inp.value !== anatomyDraftText) inp.value = anatomyDraftText;
    }

    updateAnatomyPreview();
  }

  function renderQueryRecipes(): void {
    const activeSource = getActiveSource();
    const activePreset = QUERY_PRESETS.find((p) => p.id === activeRecipeId) ?? QUERY_PRESETS[0];
    const res = getCachedQuery(activeSource, activePreset.query);

    if (!queryPanelInitialized) {
      queryPanelInitialized = true;
      const tabsHtml = buildQueryTabsHtml(activePreset.id);

      queryRecipesEl.innerHTML = `
        <div class="il-panel-head il-panel-head--between">
          <span>Live query recipes</span>
          <span class="il-recipe-meta" data-qpanel-meta></span>
        </div>
        <div class="il-qtab-strip" role="group" aria-label="Live query presets">${tabsHtml}</div>
        <div class="il-qexpr-bar">
          <code class="il-qexpr-code" data-qpanel-expr></code>
          <button type="button" class="il-script-btn" data-run-recipe="" data-qpanel-open>Open in workbench ↑</button>
        </div>
        <div class="il-recipe-preview">
          <div class="il-recipe-caption" data-qpanel-caption></div>
          <div class="il-recipe-hits" data-qpanel-hits></div>
        </div>
      `;
      queryTabEls = Array.from(queryRecipesEl.querySelectorAll<HTMLButtonElement>(".il-qtab-btn"));
      queryMetaEl = queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-meta]");
      queryExprCodeEl = queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-expr]");
      queryOpenBtnEl = queryRecipesEl.querySelector<HTMLButtonElement>("[data-qpanel-open]");
      queryCaptionEl = queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-caption]");
      queryHitsEl = queryRecipesEl.querySelector<HTMLElement>("[data-qpanel-hits]");
    } else {
      for (let i = 0; i < queryTabEls.length; i++) {
        const btn = queryTabEls[i];
        const pressed = btn.dataset.selectRecipe === activePreset.id ? "true" : "false";
        if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
      }
    }

    if (queryMetaEl) {
      queryMetaEl.textContent = res.ok
        ? `${res.items.length} ${res.items.length === 1 ? "match" : "matches"} · local WASM`
        : "";
    }
    if (queryExprCodeEl) queryExprCodeEl.innerHTML = renderHighlightedQueryHtml(activePreset.query);
    if (queryOpenBtnEl) queryOpenBtnEl.dataset.runRecipe = activePreset.query;
    if (queryCaptionEl) queryCaptionEl.textContent = activePreset.description;
    if (queryHitsEl) {
      queryHitsEl.innerHTML = res.ok
        ? res.items
            .slice(0, 4)
            .map((item) => {
              const isAi = item.blame?.actorKind === "ai";
              const isVerified = isAi && item.blame?.status === "verified";
              const aiLabel = formatActorDisplay(item.blame?.by, { compactAi: true }) || "ai";
              const provInner = isAi
                ? isVerified
                  ? `<span class="il-ai-pill is-verified">${escapeHtml(aiLabel)} ✓</span>`
                  : `<span class="il-ai-pill">${escapeHtml(aiLabel)} · proposed</span>`
                : escapeHtml(formatActorDisplay(item.blame?.by));
              return `
                <div class="il-recipe-hit">
                  <span class="il-res-ref">${escapeHtml(humanRefLabel(item.ref))}</span>
                  <span class="il-recipe-hit-text">${renderResultSummaryHtml(item)}</span>
                  <span class="il-recipe-hit-by" data-ai="${isAi && !isVerified ? "true" : "false"}" data-verified="${isVerified ? "true" : "false"}">${provInner}</span>
                </div>
              `;
            })
            .join("")
        : `<div class="il-after-nudge"><div class="il-nudge-text">No matches in this sample.</div></div>`;
    }
  }

  function renderProvenanceDemo(): void {
    const baseDoc = `by human:dylan\nv11n eng\n@ROM.8.15-17\n  xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]\n`;
    const handle = userHandleFor(accountGrant);
    const displayHandle = formatActorDisplay(handle);
    const activeDoc = provDemoVerified ? verifyLineInSource(baseDoc, 4, handle) : baseDoc;
    const activeLine = activeDoc.split("\n")[3]?.trim() ?? "";
    const parsed = parseDocument(activeDoc);
    const art = parsed.artifacts[0];
    const verified = art?.blame.status === "verified";

    const buildProvLineHtml = (line: string): string => {
      const parts = line.split(/(by ai:[a-z0-9._-]+|verified human:[a-z0-9._-]+\s+\d{4}-\d{2}-\d{2})/i);
      return parts
        .map((part) => {
          if (/^by ai:/i.test(part)) {
            return `<mark class="il-prov-chip il-prov-chip--ai">${escapeHtml(part)}</mark>`;
          }
          if (/^verified human:/i.test(part)) {
            return `<mark class="il-prov-chip il-prov-chip--ok">${escapeHtml(part)}</mark>`;
          }
          return renderHighlightedLine(part);
        })
        .join("");
    };
    const renderedLineHtml = buildProvLineHtml(activeLine);

    const checkSvg = `<svg class="il-prov-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.25 6.25L4.75 8.75L9.75 3.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    provSpecimenEl.innerHTML = `
      <div class="il-prov-state">
        <div class="il-prov-state-head">
          <span class="il-prov-label ${verified ? "il-prov-label--ok" : "il-prov-label--ai"}">
            ${verified ? `${checkSvg}Verified by ${escapeHtml(displayHandle)} · AI Attribution Preserved` : "Proposed · AI Draft"}
          </span>
          <button type="button" class="il-mini-action" data-action="toggle-prov-demo" data-active="${verified ? "true" : "false"}">
            ${verified ? "Reset to proposed" : `Verify as ${escapeHtml(displayHandle)}`}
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
        (sample.id === "capture" && importFilename === "voice-note.txt") ||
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

    const isCaptureTab = activeImportSample.id === "capture";
    captureMicBtnEl.hidden = !isCaptureTab;
    captureMicBtnEl.dataset.recording = captureRecording ? "true" : "false";
    const nextMicLabel = captureRecording ? "Stop" : "Mic";
    if (captureMicLabelEl.textContent !== nextMicLabel) captureMicLabelEl.textContent = nextMicLabel;
    if (importHintEl) {
      const wantHtml = isCaptureTab
        ? `Local in WASM · voice, text, or <a class="il-port-capture-link" href="https://capture.interleaf.bible">Supernote &amp; scans</a>`
        : `Local in WASM · paste or drop any export`;
      if (importHintEl.innerHTML !== wantHtml) importHintEl.innerHTML = wantHtml;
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
    }

    for (let i = 0; i < exportTabEls.length; i++) {
      const btn = exportTabEls[i];
      const pressed = btn.dataset.exportMode === exportViewMode ? "true" : "false";
      if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
    }

    const handle = userHandleFor(accountGrant);
    const cacheKey = `${exportViewMode}|${handle}|${importFilename}|${importInputText}`;
    let cached = portCache.get(cacheKey);
    if (!cached) {
      try {
        const converted = importToLeaf(importInputText, {
          format: "auto",
          filename: importFilename,
          by: handle,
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
      const importCta = accountGrant
        ? `<button type="button" class="il-btn-compose" data-action="import-to-account">Import to my .leaf</button>`
        : `<button type="button" class="il-btn-compose" data-action="signin-and-import">Sign in to import</button>`;
      const marksLbl = `${cached.marks} ${cached.marks === 1 ? "highlight" : "highlights"}`;
      const notesLbl = `${cached.notes} ${cached.notes === 1 ? "note" : "notes"}`;
      const xrefsPart = cached.xrefs > 0 ? ` · ${cached.xrefs} ${cached.xrefs === 1 ? "xref" : "xrefs"}` : "";
      portStatsEl.innerHTML = `
        <span>${escapeHtml(cached.format)} · ${marksLbl} · ${notesLbl}${xrefsPart}</span>
        ${importCta}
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
          <div class="il-yv-tag-row" role="group" aria-label="Optional tag when merging into primary .leaf">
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
        ? accountGrant
          ? `<button type="button" class="il-btn-compose" data-action="import-to-account">Merge into my .leaf</button>`
          : `<button type="button" class="il-btn-compose" data-action="signin-and-import">Sign in &amp; merge</button>`
        : youversionReview.kind !== "busy"
          ? `<button type="button" class="il-mini-action" data-action="connect-youversion">Retry YouVersion</button>`
          : "";
      const secondaryBtns = youversionReview.hasArtifacts
        ? `
          <a class="il-mini-action il-yv-open-reader" href="/" data-full-nav="1">Open in Reader</a>
          <button type="button" class="il-mini-action" data-action="download-converted">${renderDownloadIconSvg()}Download ${escapeHtml(youversionReview.savedLeafName ?? "youversion.leaf")}</button>
          <button type="button" class="il-link-btn" data-action="copy-converted">Copy .leaf</button>
        `
        : "";
      yvReviewEl.innerHTML = `
        <div class="il-yv-review-head">
          <div class="il-yv-review-title-wrap">
            <span class="il-yv-review-badge">${escapeHtml(badgeLabel)}</span>
            <strong class="il-yv-review-title">${escapeHtml(youversionReview.headline)}</strong>
          </div>
          ${youversionReview.kind !== "busy" ? `<button type="button" class="il-link-btn" data-action="dismiss-yv-review">Dismiss</button>` : ""}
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
        ? `<button type="button" class="il-link-btn" data-action="view-imported-top">View in workbench ↑</button>`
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
          <button type="button" class="il-link-btn" data-action="dismiss-import-notice">Dismiss</button>
        </span>
      `;
    } else {
      portNoticeEl.hidden = true;
      portNoticeEl.innerHTML = "";
    }
  }

  function renderLibraryShelf(): void {
    if (!libraryTabsEl || !libraryListEl || !libraryFootEl) return;

    libraryTabsEl.innerHTML = LIBRARY_CATEGORIES.map(
      (cat) => `
        <button
          type="button"
          class="il-preset-btn"
          data-lib-cat="${cat.id}"
          aria-pressed="${libraryCategory === cat.id ? "true" : "false"}"
        >${escapeHtml(cat.label)}</button>
      `,
    ).join("");

    if (libraryError) {
      libraryListEl.innerHTML = `<div class="il-lib-empty">${escapeHtml(libraryError)}</div>`;
      return;
    }
    if (!libraryCatalog) {
      libraryListEl.innerHTML = `<div class="il-lib-empty">Loading open .leaf library…</div>`;
      return;
    }

    const packs = libraryCatalog.packs.filter(
      (p) => libraryCategory === "all" || p.category === libraryCategory,
    );
    if (packs.length === 0) {
      libraryListEl.innerHTML = `<div class="il-lib-empty">No packs in this category yet.</div>`;
      return;
    }

    libraryListEl.innerHTML = packs
      .map((pack) => {
        const chosenBook =
          pack.kind === "sharded"
            ? (librarySelectedBook.get(pack.id) ?? pickDefaultBookForPack(pack, "ROM"))
            : null;
        const sel = resolvePackSelection(pack, chosenBook);
        if (!sel) return "";
        const bookCodes = pack.kind === "sharded" ? orderedPackBookCodes(pack) : [];
        const fullOptionHtml = pack.path
          ? `<option value="${FULL_PACK_BOOK_CODE}"${chosenBook === FULL_PACK_BOOK_CODE ? " selected" : ""}>${escapeHtml(fullWorkOptionLabel(pack))}</option>`
          : "";
        const selectHtml =
          pack.kind === "sharded" && bookCodes.length > 0
            ? `<select class="il-lib-select" aria-label="Choose full work or Bible book for ${escapeHtml(pack.shortTitle)}" data-lib-book="${escapeHtml(pack.id)}">
                ${fullOptionHtml}
                ${bookCodes
                  .map(
                    (code) =>
                      `<option value="${escapeHtml(code)}"${code === chosenBook ? " selected" : ""}>${escapeHtml(bookDisplayName(code))}</option>`,
                  )
                  .join("")}
              </select>`
            : `<span class="il-lib-scope">Full work</span>`;
        const isBusy = libraryBusyKey === pack.id;
        const counts = formatLibraryCounts(sel.notes, sel.xrefs, sel.chains);
        const wireLbl = formatLibraryBytes(sel.brBytes);
        const rawLbl = formatLibraryBytes(sel.rawBytes);
        const downloadHref = resolveLibraryUrl(sel.path, true);
        return `
          <div class="il-lib-row">
            <div class="il-lib-main">
              <div class="il-lib-name-line">
                <span class="il-lib-name">${escapeHtml(pack.shortTitle)}</span>
                <span class="il-lib-license">${escapeHtml(formatCompactLicense(pack.license))}</span>
              </div>
              <p class="il-lib-desc">${escapeHtml(pack.description)}</p>
              <div class="il-lib-meta">
                <span>${escapeHtml(counts)}</span>
                <span aria-hidden="true">·</span>
                <span title="Compressed wire transfer (${escapeHtml(rawLbl)} plain .leaf)">${escapeHtml(wireLbl)} br</span>
                <span aria-hidden="true">·</span>
                <span>${escapeHtml(pack.by)}</span>
              </div>
            </div>
            <div class="il-lib-controls">
              ${selectHtml}
              <div class="il-lib-actions">
                <button
                  type="button"
                  class="il-link-btn"
                  data-lib-preview="${escapeHtml(pack.id)}"
                  ${isBusy ? "disabled" : ""}
                >${isBusy ? "Loading…" : "Preview"}</button>
                <button
                  type="button"
                  class="il-mini-action"
                  data-lib-open="${escapeHtml(pack.id)}"
                  ${isBusy ? "disabled" : ""}
                >Open in Reader</button>
                <a
                  class="il-mini-action"
                  href="${escapeHtml(downloadHref)}"
                  download="${escapeHtml(sel.filename)}"
                >${renderDownloadIconSvg()}.leaf</a>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const t = libraryCatalog.totals;
    const savedPct = Math.round((1 - t.brBytes / Math.max(1, t.rawBytes)) * 100);
    libraryFootEl.innerHTML = `
      <span>${t.packs} open packs · ${t.files} canonical .leaf files · ${formatLibraryBytes(t.rawBytes)} plain → ${formatLibraryBytes(t.brBytes)} Brotli-11 (-${savedPct}%)</span>
    `;
  }

  async function initLibraryShelf(): Promise<void> {
    if (!libraryListEl) return;
    try {
      libraryCatalog = await fetchLibraryCatalog();
      libraryError = null;
    } catch (err) {
      libraryError =
        err instanceof Error ? err.message : "Open .leaf library could not be loaded right now.";
    }
    renderLibraryShelf();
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

    const recipeBtn = target.closest<HTMLElement>("[data-run-recipe]");
    if (recipeBtn?.dataset.runRecipe) {
      const recipe = recipeBtn.dataset.runRecipe;
      stopAutoCycle();
      withWasm(() => {
        applyQueryPresetToBlocks(recipe);
        const res = getCachedQuery(getActiveSource(), composeQueryFromBlocks());
        if (res.ok && res.items[0]) {
          activeRef = res.items[0].ref;
          activeSourceLine = res.items[0].sourceLine ?? null;
        }
        renderDecades();
        renderWorkbench(true);
        if (isDesktopSnapActive()) {
          snapToStop(0);
        } else {
          document.getElementById("workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        qbTargetEl.focus();
      });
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
      } else if (action === "rb-oauth") {
        stopAutoCycle();
        authError = null;
        void startAccountOAuthSignIn(undefined, "/landing").then(({ error }) => {
          if (error) {
            authError = error;
            renderAccountUi();
          }
        });
      } else if (action === "open-create-guide") {
        stopAutoCycle();
        createGuideOpen = !createGuideOpen;
        composerOpen = false;
        renderAccountUi();
      } else if (action === "close-create-guide") {
        createGuideOpen = false;
        renderAccountUi();
      } else if (action === "rb-signout") {
        void liveAccountClient.signOut().then(() => {
          withWasm(() => {
            accountGrant = null;
            personalSource = null;
            accountStatus = "disconnected";
            sourceMode = "demo";
            applyQueryPresetToBlocks(QUERY_PRESETS[0].query);
            renderAccountUi();
            renderWorkbench(false);
            setStatus("Signed out of route.bible.");
          });
        });
      } else if (action === "mode-personal") {
        withWasm(() => {
          sourceMode = "personal";
          qbTarget = "notes";
          qbScope = "";
          qbAuthor = "";
          qbTag = "";
          renderAccountUi();
          renderWorkbench(false);
        });
      } else if (action === "mode-demo") {
        withWasm(() => {
          sourceMode = "demo";
          applyQueryPresetToBlocks(QUERY_PRESETS[0].query);
          renderAccountUi();
          renderWorkbench(false);
        });
      } else if (action === "toggle-composer") {
        stopAutoCycle();
        composerOpen = !composerOpen;
        createGuideOpen = false;
        composerError = null;
        renderAccountUi();
        if (composerOpen) {
          withWasm(() => {
            composeRefEl.value = humanRefLabel(activeRef);
            composeBodyEl.focus();
          });
        }
      } else if (action === "close-composer") {
        composerOpen = false;
        composerError = null;
        renderAccountUi();
      } else if (action === "dismiss-notice") {
        authError = null;
        guestSavedNotice = false;
        renderAccountUi();
      } else if (action === "toggle-hl") {
        stopAutoCycle();
        withWasm(() => toggleRom81Highlight());
      } else if (action === "verify-ai") {
        stopAutoCycle();
        const ln = Number(actionEl?.dataset.verifyLine);
        withWasm(() => verifyAiArtifact(parseDocument(getActiveSource()), Number.isFinite(ln) && ln > 0 ? ln : null));
      } else if (action === "copy-leaf") {
        const src = getActiveSource();
        const name = sourceMode === "personal" ? "personal.leaf" : "dylan-bible.leaf";
        void navigator.clipboard?.writeText(src).then(() => setStatus(`Copied ${name} to clipboard.`));
      } else if (action === "download-leaf") {
        const src = getActiveSource();
        const name = sourceMode === "personal" ? "personal.leaf" : "dylan-bible.leaf";
        downloadTextFile(name, src);
        setStatus(`Downloaded ${name}.`);
      } else if (action === "download-converted") {
        withWasm(() => {
          const converted = importToLeaf(importInputText, {
            format: "auto",
            filename: importFilename,
            by: userHandleFor(accountGrant),
          });
          if (exportViewMode === "markdown") {
            downloadTextFile("converted-study.md", exportToMarkdown(converted.source));
          } else {
            downloadTextFile("converted-study.leaf", converted.source);
          }
        });
      } else if (action === "copy-converted") {
        withWasm(() => {
          try {
            const converted = importToLeaf(importInputText, {
              format: "auto",
              filename: importFilename,
              by: userHandleFor(accountGrant),
            });
            const payload = exportViewMode === "markdown" ? exportToMarkdown(converted.source) : converted.source;
            void navigator.clipboard?.writeText(payload).then(() => {
              importFeedbackKind = "info";
              importFeedbackShowWorkbench = false;
              importFeedback = `Copied ${exportViewMode === "markdown" ? "Markdown" : ".leaf"} output to clipboard.`;
              renderPortability();
            });
          } catch {
            // Ignore invalid input
          }
        });
      } else if (action === "capture-mic") {
        stopAutoCycle();
        if (captureRecording && captureRec) {
          captureRec.stop();
          return;
        }
        const win = window as unknown as {
          SpeechRecognition?: new () => BrowserSpeechRecognition;
          webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
        };
        const SpeechRecCtor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
        if (!SpeechRecCtor) {
          importFeedbackKind = "info";
          importFeedbackShowWorkbench = false;
          importFeedbackActionHref = "https://capture.interleaf.bible";
          importFeedbackActionLabel = "Open Capture";
          importFeedback = "Live browser voice dictation isn't supported here — open Capture for voice, Supernote, and scans.";
          withWasm(() => renderPortability());
          return;
        }
        try {
          const rec = new SpeechRecCtor();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = navigator.language || "en-US";
          const isDefaultSample = importInputText.trim() === activeImportSample.content.trim();
          captureBaseText = isDefaultSample ? "" : importInputText.trimEnd();
          if (isDefaultSample) {
            importFilename = "voice-note.txt";
            importInputText = "";
          }
          rec.onresult = (ev) => {
            const parts: string[] = [];
            for (let i = 0; i < ev.results.length; i++) {
              const t = ev.results[i]?.[0]?.transcript?.trim();
              if (t) parts.push(t);
            }
            const spoken = parts.join("\n");
            importInputText = captureBaseText && spoken ? `${captureBaseText}\n${spoken}` : spoken || captureBaseText;
            withWasm(() => renderPortability());
          };
          rec.onerror = (ev) => {
            captureRecording = false;
            captureRec = null;
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            importFeedbackActionHref = null;
            importFeedbackActionLabel = null;
            importFeedback =
              ev.error === "not-allowed"
                ? "Microphone permission was denied."
                : `Voice dictation stopped (${ev.error ?? "unavailable"}).`;
            withWasm(() => renderPortability());
          };
          rec.onend = () => {
            captureRecording = false;
            captureRec = null;
            withWasm(() => renderPortability());
          };
          captureRec = rec;
          captureRecording = true;
          importFeedback = "";
          importFeedbackActionHref = null;
          importFeedbackActionLabel = null;
          rec.start();
          withWasm(() => renderPortability());
        } catch {
          captureRecording = false;
          captureRec = null;
          importFeedbackKind = "error";
          importFeedbackShowWorkbench = false;
          importFeedbackActionHref = "https://capture.interleaf.bible";
          importFeedbackActionLabel = "Open Capture";
          importFeedback = "Could not start browser voice dictation — try Interleaf Capture instead.";
          withWasm(() => renderPortability());
        }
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
        if (captureRecording && captureRec) captureRec.stop();
        importFilename = activeImportSample.filename;
        importInputText = activeImportSample.content;
        importFeedback = "";
        importFeedbackKind = "info";
        importFeedbackShowWorkbench = false;
        importFeedbackActionHref = null;
        importFeedbackActionLabel = null;
        withWasm(() => renderPortability());
      } else if (action === "import-to-account") {
        if (!accountGrant) return;
        withWasm(() => {
          if (!accountGrant) return;
          try {
            const extraTags = resolveLandingMergeTags();
            const converted = importToLeaf(importInputText, {
              format: "auto",
              filename: importFilename,
              by: userHandleFor(accountGrant),
              ...(extraTags.length > 0 ? { extraTags } : {}),
            });
            const current = personalSource ?? makeStarterPersonalLeaf(accountGrant.userName);
            const merged = mergeLeafForSync(current, converted.source, null);
            const added = merged.stats.keptRemote;
            const hasChanges = added > 0 || hasSemanticLeafChanges(current, merged.merged);
            personalSource = hasChanges ? merged.merged : current;
            sourceMode = "personal";
            qbTarget = "artifacts";
            qbScope = "";
            qbAuthor = "";
            qbTag = "";
            if (hasChanges) {
              liveAccountClient.sendEdit(merged.merged);
            }
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = true;
            const tagNote = extraTags.length > 0 ? ` (${extraTags.join(" ")})` : " (no added tags)";
            importFeedback =
              added > 0
                ? `Merged ${added} ${added === 1 ? "artifact" : "artifacts"}${tagNote} into ${accountGrant.userName}'s route.bible .leaf.`
                : hasChanges
                  ? `Updated existing entries in ${accountGrant.userName}'s route.bible .leaf.`
                  : `Those entries are already in ${accountGrant.userName}'s .leaf.`;
            setStatus(importFeedback);
            renderAccountUi();
            renderWorkbench(true);
            renderPortability();
          } catch (err) {
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            importFeedback = err instanceof Error ? err.message : "Could not import this file.";
            renderPortability();
          }
        });
      } else if (action === "signin-and-import") {
        stopAutoCycle();
        withWasm(() => {
          try {
            const extraTags = resolveLandingMergeTags();
            const converted = importToLeaf(importInputText, {
              format: "auto",
              filename: importFilename,
              by: "human:reader",
              ...(extraTags.length > 0 ? { extraTags } : {}),
            });
            window.sessionStorage.setItem(
              PENDING_IMPORT_STORAGE_KEY,
              JSON.stringify({ leafSource: converted.source, filename: importFilename } satisfies PendingImportPayload),
            );
          } catch {
            // Proceed to sign in even if storage or draft fails
          }
          void startAccountOAuthSignIn(undefined, "/landing").then(({ error }) => {
            if (error) {
              importFeedbackKind = "error";
              importFeedbackShowWorkbench = false;
              importFeedback = error;
              renderPortability();
            }
          });
        });
      } else if (action === "view-imported-top" || action === "inspect-fold-top") {
        if (isDesktopSnapActive()) {
          snapToStop(0);
        } else {
          document.getElementById("workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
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
      } else if (action === "copy-embed-snippet") {
        const text = formatEmbedHtmlSnippet(embedLeafSource);
        void navigator.clipboard?.writeText(text).then(() => {
          if (embedCopyBtnEl) {
            embedCopyBtnEl.textContent = "Copied";
            window.setTimeout(() => {
              if (embedCopyBtnEl) embedCopyBtnEl.textContent = "Copy";
            }, 1400);
          }
        });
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

    const selectRecipeEl = target.closest<HTMLElement>("[data-select-recipe]");
    if (selectRecipeEl?.dataset.selectRecipe) {
      activeRecipeId = selectRecipeEl.dataset.selectRecipe;
      withWasm(() => renderQueryRecipes());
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
        if (captureRecording && captureRec) captureRec.stop();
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

    const libCatBtn = target.closest<HTMLElement>("[data-lib-cat]");
    if (libCatBtn?.dataset.libCat) {
      libraryCategory = libCatBtn.dataset.libCat as "all" | LibraryCategory;
      renderLibraryShelf();
      return;
    }

    const libPreviewBtn = target.closest<HTMLElement>("[data-lib-preview]");
    if (libPreviewBtn?.dataset.libPreview && libraryCatalog) {
      const packId = libPreviewBtn.dataset.libPreview;
      const pack = libraryCatalog.packs.find((p) => p.id === packId);
      const sel = pack ? resolvePackSelection(pack, librarySelectedBook.get(packId)) : null;
      if (pack && sel) {
        libraryBusyKey = packId;
        renderLibraryShelf();
        void fetchLibraryLeafSource(sel.path)
          .then((src) => {
            libraryBusyKey = null;
            importFilename = sel.filename;
            const maxPreviewChars = 120_000;
            const isTruncated = src.length > maxPreviewChars;
            if (isTruncated) {
              const cutAt = src.lastIndexOf("\n@", maxPreviewChars);
              const excerpt = src.slice(0, cutAt > 2000 ? cutAt : maxPreviewChars).trimEnd();
              importInputText = `${excerpt}\n`;
            } else {
              importInputText = src;
            }
            exportViewMode = "leaf";
            importFeedback = isTruncated
              ? `Previewing opening excerpt of ${sel.label} (${formatLibraryBytes(sel.brBytes)} br → ${formatLibraryBytes(sel.rawBytes)} full .leaf). Click .leaf to download or Open in Reader for the complete file.`
              : `Loaded ${sel.label} (${formatLibraryBytes(sel.brBytes)} compressed → ${formatLibraryBytes(sel.rawBytes)} plain .leaf).`;
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = false;
            withWasm(() => renderPortability());
            renderLibraryShelf();
            focusPortabilitySection();
          })
          .catch((err) => {
            libraryBusyKey = null;
            importFeedback = err instanceof Error ? err.message : "Could not load library .leaf file.";
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            renderPortability();
            renderLibraryShelf();
          });
      }
      return;
    }

    const libOpenBtn = target.closest<HTMLElement>("[data-lib-open]");
    if (libOpenBtn?.dataset.libOpen && libraryCatalog) {
      const packId = libOpenBtn.dataset.libOpen;
      const pack = libraryCatalog.packs.find((p) => p.id === packId);
      const sel = pack ? resolvePackSelection(pack, librarySelectedBook.get(packId)) : null;
      if (pack && sel) {
        libraryBusyKey = packId;
        renderLibraryShelf();
        void fetchLibraryLeafSource(sel.path)
          .then(async (src) => {
            const savedName = await saveSeparateLeafLayerToIdb(sel.filename, src);
            libraryBusyKey = null;
            importFeedback = `Opened ${savedName} (${sel.label}) as a separate .leaf view.`;
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = true;
            renderPortability();
            renderLibraryShelf();
            window.location.href = `/?openLayer=${encodeURIComponent(savedName)}`;
          })
          .catch((err) => {
            libraryBusyKey = null;
            importFeedback = err instanceof Error ? err.message : "Could not mount library .leaf file.";
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            renderPortability();
            renderLibraryShelf();
          });
      }
      return;
    }
  });

  container.addEventListener("change", (ev) => {
    const sel = (ev.target as HTMLElement | null)?.closest<HTMLSelectElement>("[data-lib-book]");
    if (sel?.dataset.libBook) {
      librarySelectedBook.set(sel.dataset.libBook, sel.value);
      renderLibraryShelf();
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
      return;
    }
    const selectRecipeEl = target?.closest<HTMLElement>("[data-select-recipe]");
    if (selectRecipeEl?.dataset.selectRecipe) {
      ev.preventDefault();
      activeRecipeId = selectRecipeEl.dataset.selectRecipe;
      withWasm(() => renderQueryRecipes());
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
      const res = getCachedQuery(getActiveSource(), composeQueryFromBlocks());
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
    withWasm(() => {
      renderDecades();
      renderWorkbench(false);
    });
  });

  anatomyDetailEl.addEventListener("input", (ev) => {
    const input = (ev.target as HTMLElement | null)?.closest<HTMLInputElement | HTMLTextAreaElement>("[data-anatomy-input]");
    if (!input) return;
    anatomyDraftText = input.value;
    withWasm(() => updateAnatomyPreview());
  });

  importInputEl.addEventListener("input", () => {
    importInputText = importInputEl.value;
    importFeedback = "";
    importFeedbackActionHref = null;
    importFeedbackActionLabel = null;
    withWasm(() => renderPortability());
  });

  const loadUploadedFile = (file: File): void => {
    if (/\.(note|mark|rmdoc|png|jpe?g|webp)$/i.test(file.name)) {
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

  // Weighted full-section snap controller on desktop fine-pointer viewports (> 1120px & >= 660px)
  const snapStops = Array.from(
    container.querySelectorAll<HTMLElement>(".il-snap-section, .il-close-snap"),
  );
  const finePointerQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(hover: hover) and (pointer: fine)")
      : null;

  function isDesktopSnapActive(): boolean {
    return (
      window.innerWidth > 1120 &&
      window.innerHeight >= 660 &&
      (finePointerQuery ? finePointerQuery.matches : true)
    );
  }

  let snapOffsets: number[] = [];
  let snapIndex = 0;
  let snapAnimating = false;
  let snapLockUntil = 0;
  let snapRaf: number | null = null;
  let wheelAccum = 0;
  let wheelResetTimer: number | null = null;
  let wheelInertiaDir = 0;
  let lastWheelTime = 0;
  let lastWheelAbsDelta = 0;
  let lastInnerScrollTime = 0;
  let lastInnerScrollDir = 0;

  function currentNearestStop(): number {
    const scrollTop = container.scrollTop;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < snapOffsets.length; i++) {
      const dist = Math.abs(snapOffsets[i] - scrollTop);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }

  const refreshSnapOffsets = (realign = true) => {
    snapOffsets = snapStops.map((el) => el.offsetTop);
    if (realign && isDesktopSnapActive() && !snapAnimating) {
      const targetY = snapOffsets[snapIndex];
      if (targetY !== undefined && Math.abs(container.scrollTop - targetY) > 1) {
        container.scrollTop = targetY;
      }
    }
  };
  refreshSnapOffsets(false);
  if (isDesktopSnapActive()) {
    const initialHash = window.location.hash;
    let initialIdx = currentNearestStop();
    if (initialHash && initialHash.length > 1) {
      try {
        const hashTarget = container.querySelector<HTMLElement>(initialHash);
        const hashStop = hashTarget?.closest<HTMLElement>(".il-snap-section, .il-close-snap") ?? hashTarget;
        const idx = hashStop ? snapStops.indexOf(hashStop) : -1;
        if (idx >= 0) initialIdx = idx;
      } catch {
        // Ignore invalid hash selectors
      }
    }
    snapIndex = initialIdx;
    const initialY = snapOffsets[snapIndex];
    if (initialY !== undefined && Math.abs(container.scrollTop - initialY) > 1) {
      container.scrollTop = initialY;
    }
  }
  window.addEventListener("resize", () => refreshSnapOffsets(true), { passive: true });

  // Smooth paper-fold S-curve: cubic-bezier(0.25, 0.1, 0.15, 1)
  // Soft initial acceleration (zero abrupt jump), smooth glide into settle.
  function easeSnapFold(x: number): number {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const x1 = 0.25;
    const y1 = 0.1;
    const x2 = 0.15;
    const y2 = 1.0;
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    let u = x;
    for (let i = 0; i < 6; i++) {
      const xu = ((ax * u + bx) * u + cx) * u - x;
      const dx = (3 * ax * u + 2 * bx) * u + cx;
      if (Math.abs(xu) < 1e-6 || dx < 1e-6) break;
      u -= xu / dx;
    }
    const clampedU = Math.min(1, Math.max(0, u));
    return ((ay * clampedU + by) * clampedU + cy) * clampedU;
  }

  function snapToStop(targetIdx: number): void {
    const clamped = Math.max(0, Math.min(snapStops.length - 1, targetIdx));
    const stopEl = snapStops[clamped];
    if (!stopEl) return;
    const endY = stopEl.offsetTop;
    snapOffsets[clamped] = endY;

    snapIndex = clamped;
    const startY = container.scrollTop;
    if (Math.abs(endY - startY) < 2) {
      if (container.scrollTop !== endY) container.scrollTop = endY;
      return;
    }

    if (snapRaf !== null) {
      window.cancelAnimationFrame(snapRaf);
      snapRaf = null;
    }

    const dir = endY > startY ? 1 : -1;
    wheelAccum = 0;
    wheelInertiaDir = dir;

    if (prefersReducedMotion) {
      snapLockUntil = performance.now() + 360;
      container.scrollTop = endY;
      snapAnimating = false;
      return;
    }

    snapAnimating = true;
    const duration = 480;
    snapLockUntil = performance.now() + duration + 80;

    // Anchor exclusively to rAF's own monotonic vsync clock (never mix performance.now()
    // with rAF timestamps or mutate scrollTop synchronously before the first painted frame).
    let t0: number | null = null;
    const step = (now: number) => {
      if (t0 === null) t0 = now - 8;
      const p = Math.min(1, Math.max(0, (now - t0) / duration));
      container.scrollTop = startY + (endY - startY) * easeSnapFold(p);
      if (p < 1) {
        snapRaf = window.requestAnimationFrame(step);
      } else {
        container.scrollTop = endY;
        snapAnimating = false;
        snapRaf = null;
      }
    };
    snapRaf = window.requestAnimationFrame(step);
  }

  function findIsolatedScrollable(target: HTMLElement | null): HTMLElement | null {
    // Zero-reflow selector check (no getComputedStyle during 120Hz wheel events)
    const dedicated = target?.closest<HTMLElement>(
      ".il-script-code, .il-port-textarea, .il-port-output, .il-anatomy-input",
    );
    if (dedicated) return dedicated;

    const overflowable = target?.closest<HTMLElement>(
      ".il-ui-pane, .il-anatomy-after, .il-recipe-preview, .il-lib-list, .il-embed-code",
    );
    if (overflowable && overflowable.scrollHeight > overflowable.clientHeight + 1) {
      return overflowable;
    }
    return null;
  }

  container.addEventListener(
    "wheel",
    (ev) => {
      const target = ev.target as HTMLElement | null;

      // Never allow scrolling inside any scrollable container (or the raw .leaf pane) to scroll/snap the page
      const isolated = findIsolatedScrollable(target);
      if (isolated) {
        const atTop = isolated.scrollTop <= 0;
        const atBottom = isolated.scrollTop + isolated.clientHeight >= isolated.scrollHeight - 1;
        if (ev.cancelable && ((ev.deltaY < 0 && atTop) || (ev.deltaY > 0 && atBottom))) {
          ev.preventDefault();
        }
        return;
      }

      if (target?.closest(".il-script-pane")) {
        if (ev.cancelable) ev.preventDefault();
        return;
      }

      if (!isDesktopSnapActive()) return;
      if (ev.deltaY === 0 || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;

      const now = performance.now();
      const absY = Math.abs(ev.deltaY);
      const eventDir = Math.sign(ev.deltaY);

      // Allow tall snap sections (including the closing embed + footer band) to
      // scroll through their own overflow smoothly before releasing to outer navigation.
      const snapSection = target?.closest<HTMLElement>(".il-snap-section, .il-close-snap");
      if (snapSection && snapSection.scrollHeight > snapSection.clientHeight + 2) {
        const atTop = snapSection.scrollTop <= 1;
        const atBottom = snapSection.scrollTop + snapSection.clientHeight >= snapSection.scrollHeight - 2;
        if ((ev.deltaY > 0 && !atBottom) || (ev.deltaY < 0 && !atTop)) {
          lastInnerScrollTime = now;
          lastInnerScrollDir = eventDir;
          wheelAccum = 0;
          return;
        }
        // Brief cooldown after hitting the edge of an overflowing section so trailing
        // trackpad momentum does not unexpectedly catapult into the adjacent section.
        if (eventDir === lastInnerScrollDir && now - lastInnerScrollTime < 160) {
          lastInnerScrollTime = now;
          wheelAccum = 0;
          return;
        }
      }

      if (ev.cancelable) ev.preventDefault();

      const gap = now - lastWheelTime;
      lastWheelTime = now;

      if (snapAnimating || now < snapLockUntil) {
        lastWheelAbsDelta = absY;
        wheelAccum = 0;
        return;
      }

      // Absorb trailing macOS trackpad momentum after a snap completes:
      // - In Blink, momentum-phase wheel events arrive with cancelable === false.
      // - In Safari/Firefox, momentum decays continuously without a pause or velocity spike.
      if (wheelInertiaDir !== 0) {
        if (!ev.cancelable && eventDir === wheelInertiaDir) {
          lastWheelAbsDelta = absY;
          wheelAccum = 0;
          return;
        }
        if (gap >= 120 || eventDir !== wheelInertiaDir || absY > lastWheelAbsDelta * 1.45 + 6) {
          wheelInertiaDir = 0;
        } else {
          lastWheelAbsDelta = absY;
          wheelAccum = 0;
          return;
        }
      }
      lastWheelAbsDelta = absY;

      // Reset accumulator if scroll direction flips
      if (wheelAccum !== 0 && eventDir !== Math.sign(wheelAccum)) {
        wheelAccum = 0;
      }
      wheelAccum += ev.deltaY;
      if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
      wheelResetTimer = window.setTimeout(() => {
        wheelAccum = 0;
      }, 140);

      // Balanced snap weight: absorbs brief brushes, responds smoothly to deliberate scroll
      if (Math.abs(wheelAccum) < 28) return;

      const dir = wheelAccum > 0 ? 1 : -1;
      wheelAccum = 0;
      snapIndex = currentNearestStop();
      snapToStop(snapIndex + dir);
    },
    { passive: false },
  );

  // Keep Tab keyboard focus cleanly aligned to full-viewport section stops
  container.addEventListener("focusin", (ev) => {
    if (!isDesktopSnapActive() || snapAnimating) return;
    const stopEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".il-snap-section, .il-close-snap");
    if (!stopEl) return;
    const idx = snapStops.indexOf(stopEl);
    if (idx < 0) return;
    if (idx !== snapIndex) {
      snapToStop(idx);
    } else if (Math.abs(container.scrollTop - stopEl.offsetTop) > 1) {
      container.scrollTop = stopEl.offsetTop;
    }
  });

  // Intercept in-page anchor links (#one-file, #syntax, #queries, #portability) for weighted snap
  container.addEventListener("click", (ev) => {
    const link = (ev.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const hash = link.getAttribute("href");
    if (!hash || hash === "#") return;
    const targetEl = container.querySelector<HTMLElement>(hash);
    if (!targetEl) return;
    ev.preventDefault();
    if (isDesktopSnapActive()) {
      const snapTarget = targetEl.closest<HTMLElement>(".il-snap-section, .il-close-snap") ?? targetEl;
      const idx = snapStops.indexOf(snapTarget);
      if (idx >= 0) {
        if (targetEl.scrollTop > 0) targetEl.scrollTop = 0;
        snapToStop(idx);
        return;
      }
    }
    targetEl.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  });

  window.addEventListener("keydown", (ev) => {
    if (!isLandingVisible() || !isDesktopSnapActive()) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) {
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "PageDown") {
      ev.preventDefault();
      if (!snapAnimating) snapIndex = currentNearestStop();
      snapToStop(snapIndex + 1);
    } else if (ev.key === "ArrowUp" || ev.key === "PageUp") {
      ev.preventDefault();
      if (!snapAnimating) snapIndex = currentNearestStop();
      snapToStop(snapIndex - 1);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      snapToStop(0);
    } else if (ev.key === "End") {
      ev.preventDefault();
      snapToStop(snapStops.length - 1);
    }
  });

  let snapSettleTimer: number | null = null;
  container.addEventListener("scroll", () => {
    if (!isDesktopSnapActive() || snapAnimating) return;
    if (snapSettleTimer !== null) window.clearTimeout(snapSettleTimer);
    snapSettleTimer = window.setTimeout(() => {
      snapIndex = currentNearestStop();
    }, 120);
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
        renderAccountUi();
        composeRefEl.focus();
        return;
      }
      if (!body) {
        composerError = "Enter a margin note before saving.";
        renderAccountUi();
        composeBodyEl.focus();
        return;
      }

      const stmt = formatNoteStatement(body, tag);
      const next = insertIntoRefBlock(getActiveSource(), canonicalRef, stmt);
      setActiveSource(next, true);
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

      if (accountGrant && sourceMode === "personal") {
        setStatus(`Saved & synced note on ${humanRefLabel(canonicalRef)} to route.bible.`);
      } else {
        guestSavedNotice = true;
        try {
          window.sessionStorage.setItem(
            PENDING_NOTE_STORAGE_KEY,
            JSON.stringify({ ref: canonicalRef, body, tag } satisfies PendingDraftNote),
          );
        } catch {
          // Ignore restricted session storage
        }
        setStatus(`Added note on ${humanRefLabel(canonicalRef)} to local .leaf preview.`);
      }

      renderAccountUi();
      renderWorkbench(true);
    });
  });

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

  yvReviewEl.addEventListener("input", (ev) => {
    const inp = (ev.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-yv-custom-tag]");
    if (inp) yvMergeCustomTag = inp.value;
  });

  function focusPortabilitySection(instant = false): void {
    const portIdx = snapStops.findIndex((el) => el.id === "portability");
    if (isDesktopSnapActive() && portIdx >= 0) {
      snapToStop(portIdx);
    } else {
      document
        .getElementById("portability")
        ?.scrollIntoView({ behavior: instant ? "auto" : "smooth", block: "start" });
    }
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
                by: userHandleFor(accountGrant),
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
                ? `Saved automatically as a separate ${savedLeafName ?? "youversion.leaf"} file (${marksLbl} · ${notesLbl}${skippedPart}). Open it in Reader as-is, or optionally merge into your primary .leaf below.`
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

  function renderEmbedControls(): void {
    if (embedSnippetEl) {
      embedSnippetEl.innerHTML = renderHighlightedEmbedHtmlSnippet(embedLeafSource);
    }
    if (embedWidgetEl && !embedHydrated) {
      const pre = embedWidgetEl.querySelector("pre");
      if (pre) pre.textContent = embedLeafSource;
    }
  }

  async function ensureEmbedHydrated(): Promise<void> {
    if (embedHydrated || embedHydrating || !embedWidgetEl) return;
    embedHydrating = true;
    try {
      if (!isWasmReady()) {
        await initInterleafWasm();
      }
      const mod = await import("../../packages/interleaf-embed/core.js");
      const embedEngine = {
        parse: parseDocument,
        parseRef,
        humanRefLabel,
        engMaxVerse,
        findPhraseSpan,
        tokenizeScript: (src: string) =>
          tokenizeScript(src) as ReadonlyArray<readonly { readonly kind: string; readonly text: string }[]>,
      };
      const fallbackSource = mod.createBibleSdkSource(embedEngine);
      mod.defineInterleafPassage({
        engine: embedEngine,
        source: {
          id: fallbackSource.id,
          defaultVersionId: "BSB",
          bibleProvider: fallbackSource.bibleProvider,
          peek(canonRef, versionId) {
            return (
              lookupSeededBsbPassage(embedEngine, EMBED_BSB_SEED, canonRef, versionId) ??
              fallbackSource.peek?.(canonRef, versionId)
            );
          },
          async getPassage(canonRef, versionId) {
            return (
              lookupSeededBsbPassage(embedEngine, EMBED_BSB_SEED, canonRef, versionId) ??
              fallbackSource.getPassage(canonRef, versionId)
            );
          },
        },
      });
      embedHydrated = true;
    } catch {
      // Keep light-DOM .leaf fallback intact if dynamic import fails
    } finally {
      embedHydrating = false;
    }
  }

  if (embedWidgetEl) {
    embedWidgetEl.addEventListener("interleaf-change", (ev) => {
      const detail = (ev as CustomEvent<{ source?: string }>).detail;
      if (typeof detail?.source === "string" && detail.source !== embedLeafSource) {
        embedLeafSource = detail.source;
        if (embedSnippetEl) {
          embedSnippetEl.innerHTML = renderHighlightedEmbedHtmlSnippet(embedLeafSource);
        }
      }
    });
  }

  let embedObserver: IntersectionObserver | null = null;
  if (embedSectionEl && typeof IntersectionObserver !== "undefined") {
    embedObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          embedObserver?.disconnect();
          embedObserver = null;
          void ensureEmbedHydrated();
        }
      },
      { rootMargin: "320px 0px" },
    );
    embedObserver.observe(embedSectionEl);
  }

  const hasAuthCallback = new URLSearchParams(window.location.search).get("rb_auth") === "1";
  if (hydratedFromSsr) {
    if (prefersReducedMotion) {
      for (let i = 0; i < railBtnEls.length; i++) {
        railBtnEls[i].dataset.auto = "false";
      }
    }
    startAutoCycle();
    withWasm(() => {
      void initYouVersionImport();
      void initLibraryShelf();
    });
    if (accountGrant || hasAuthCallback) {
      withWasm(() => {
        void initAccountSession();
      });
    }
  } else {
    renderAccountUi();
    renderDecades();
    renderWorkbench();
    renderSyntaxAnatomy();
    renderQueryRecipes();
    renderPortability();
    renderEmbedControls();
    renderProvenanceDemo();
    startAutoCycle();
    void initYouVersionImport();
    void initLibraryShelf();
    void initAccountSession();
  }


  return {
    pause() {
      if (captureRecording && captureRec) {
        captureRec.stop();
      }
      embedObserver?.disconnect();
      embedObserver = null;
      if (autoCycleTimer !== null) {
        window.clearInterval(autoCycleTimer);
        autoCycleTimer = null;
      }
      if (snapRaf !== null) {
        window.cancelAnimationFrame(snapRaf);
        snapRaf = null;
        snapAnimating = false;
      }
    },
    resume() {
      document.title = "Interleaf | Digital notes you can pass on";
      document.documentElement.classList.remove("theme-ink");
      document.documentElement.classList.add("il-landing-snap", "il-landing-snap-ready");
      refreshSnapOffsets(true);
      startAutoCycle();
    },
  };
}
