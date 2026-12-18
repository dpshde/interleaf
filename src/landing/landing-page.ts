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
import { tokenizeScript, tokenizeScriptLine, type HighlightToken } from "../core/highlight";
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
import { hasSemanticLeafChanges } from "../core/workspace";
import {
  completeYouVersionImport,
  fetchYouVersionConfig,
  formatYouVersionImportJson,
  inspectYouVersionOAuthCallback,
  startYouVersionOAuthImport,
  stripYouVersionCallbackParams,
  type YouVersionServerConfig,
} from "../core/youversion-import";
import {
  DECADE_FOLDS,
  ILLUSTRATIVE_LEAF_SOURCE,
  IMPORT_SAMPLES,
  QUERY_PRESETS,
  SYNTAX_ANATOMY,
  VERSE_SNIPPETS,
  type ImportSample,
} from "./sample-data";
import "./landing.css";

const LANDING_FONTS_URL =
  "https://fonts.googleapis.com/css2?family=Literata:ital,opsz,wght@0,7..72,400..600;1,7..72,400&family=Puritan:wght@400;700&display=swap";

function ensureLandingFonts(): void {
  if (document.querySelector('link[data-interleaf-landing-fonts="1"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = LANDING_FONTS_URL;
  link.dataset.interleafLandingFonts = "1";
  document.head.appendChild(link);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderBrandMarkSvg(idSuffix = "hero", className = "il-brand-mark"): string {
  const clipId = `il-brand-nib-${idSuffix}`;
  return `<svg class="${className}" viewBox="0 0 100 100" fill="none" aria-hidden="true">
    <rect width="100" height="100" rx="22" fill="#F8F6E7" />
    <g transform="translate(-0.34 0.15) rotate(14 50 50)">
      <path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18" />
      <defs>
        <clipPath id="${clipId}">
          <path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z" />
        </clipPath>
      </defs>
      <g clip-path="url(#${clipId})">
        <polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29" />
        <polygon points="50,20 85,20 85,63.5 50,69" fill="#942818" />
        <polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E" />
        <polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3" />
        <g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)">
          <path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7" />
        </g>
        <polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7" />
      </g>
    </g>
    <rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5" />
  </svg>`;
}

function renderCreaseBackgroundSvg(): string {
  return `<svg class="il-crease-svg" viewBox="0 0 720 900" preserveAspectRatio="none" aria-hidden="true">
    <line x1="360" y1="0" x2="360" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="0" y1="68" x2="720" y2="68" stroke="rgba(248,246,231,0.16)" stroke-width="1" />
    <line x1="0" y1="0" x2="720" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="720" y1="0" x2="0" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="360" y1="0" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
    <line x1="360" y1="900" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
  </svg>`;
}

function renderInlineArrowSvg(bidirectional = false): string {
  return bidirectional
    ? `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M3.5 2L1 5l2.5 3M10.5 2L13 5l-2.5 3M1.5 5h11" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    : `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M8.5 2L12 5l-3.5 3M1.5 5h10" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderUploadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 9.5V2.5M4 5.25L7 2.25l3 3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderDownloadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 2.25v7M4 6.5L7 9.5l3-3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderYouVersionConnectIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 2.5h5.75A1.75 1.75 0 0 1 10.5 4.25v7.25H4.25A1.25 1.25 0 0 1 3 10.25V2.5Zm0 7.75h7.5M5.25 5.25h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderChevronSvg(): string {
  return `<svg class="il-res-chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M1.5 1.25L5 4.75l3.5-3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function formatRichNoteText(raw: string): string {
  let html = escapeHtml(raw);
  html = html.replace(/\[\[([A-Z0-9._-]+)\]\]/g, (_m, refCode: string) => {
    const parsed = parseRef(refCode);
    const label = parsed ? humanRefLabel(parsed.canonical) : refCode;
    return `<span class="il-detail-inline-ref">${escapeHtml(label)}</span>`;
  });
  html = html.replace(/\(([GH]\d{1,5})\)/g, (_m, code: string) => `<span class="il-detail-strongs">${escapeHtml(code)}</span>`);
  return html;
}

function renderResultDetailHtml(
  item: QueryResultItem,
  artifact: Artifact | null,
  chain: ChainDef | null,
): string {
  let bodyHtml = "";

  if (artifact?.kind === "note") {
    if (artifact.outlineLines && artifact.outlineLines.length > 0) {
      const bullets = artifact.outlineLines
        .map((line) => `<li>${formatRichNoteText(line.replace(/^\s*[-*]\s+/, ""))}</li>`)
        .join("");
      bodyHtml = `<ul class="il-detail-bullets">${bullets}</ul>`;
    } else {
      bodyHtml = `<p class="il-detail-body">${formatRichNoteText(artifact.text)}</p>`;
    }
  } else if (artifact?.kind === "mark") {
    const hlCls = artifact.style === "blue" ? "il-hl il-hl-blue" : "il-hl il-hl-gold";
    const quotePart = artifact.quote
      ? `<mark class="${hlCls}">“${escapeHtml(artifact.quote)}”</mark>`
      : `<span>${escapeHtml(artifact.style)} highlight</span>`;
    const trPart = artifact.tr ? `<span class="il-detail-tr">${escapeHtml(artifact.tr)}</span>` : "";
    bodyHtml = `<p class="il-detail-body">${quotePart}${trPart}</p>`;
  } else if (chain) {
    const seq = chain.refs
      .map((r) => `<span>${escapeHtml(humanRefLabel(r))}</span>`)
      .join(renderInlineArrowSvg(false));
    bodyHtml = `
      <p class="il-detail-body il-detail-chain-head"><strong>${escapeHtml(chain.name)}</strong> <span class="il-detail-rel">${escapeHtml(chain.rel)}</span></p>
      <div class="il-detail-chain-seq">${seq}</div>
    `;
  } else if (artifact?.kind === "xref") {
    bodyHtml = `
      <div class="il-detail-chain-seq">
        <span>${escapeHtml(humanRefLabel(artifact.from))}</span>
        ${renderInlineArrowSvg(artifact.bidirectional)}
        <span>${escapeHtml(humanRefLabel(artifact.to))}</span>
        <span class="il-detail-rel">${escapeHtml(artifact.rel)}</span>
      </div>
    `;
  } else if (artifact?.kind === "read") {
    const parts = [`Read on ${artifact.date}`];
    if (artifact.plan) parts.push(`plan ${artifact.plan}`);
    if (artifact.tr) parts.push(artifact.tr);
    bodyHtml = `<p class="il-detail-body">${escapeHtml(parts.join(" · "))}</p>`;
  } else {
    bodyHtml = `<p class="il-detail-body">${renderResultSummaryHtml(item)}</p>`;
  }

  const tags = artifact && "tags" in artifact ? artifact.tags : [];
  const tagsHtml =
    tags.length > 0
      ? `<span class="il-detail-tags">${tags.map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</span>`
      : "";

  const blame = artifact?.blame ?? chain?.blame ?? item.blame;
  let provHtml = "";
  if (blame) {
    if (blame.actorKind === "ai" && blame.status === "verified") {
      const verifier = formatActorDisplay(blame.verifiedBy);
      const verStamp = [verifier, blame.verifiedDate].filter(Boolean).join(" ");
      provHtml = `<span class="il-detail-prov" data-verified="true"><span class="il-ai-pill is-verified">${escapeHtml(formatActorDisplay(blame.by))}</span> · verified by ${escapeHtml(verStamp)}</span>`;
    } else if (blame.actorKind === "ai") {
      provHtml = `<span class="il-detail-prov" data-ai="true"><span class="il-ai-pill">${escapeHtml(formatActorDisplay(blame.by))} · proposed</span></span>`;
    } else {
      const dateStr = blame.date ?? item.date ?? "";
      provHtml = `<span class="il-detail-prov">${escapeHtml(formatActorDisplay(blame.by))}${dateStr ? ` · ${escapeHtml(dateStr)}` : ""}</span>`;
    }
  }

  const startLine = artifact?.line ?? chain?.line ?? item.sourceLine ?? null;
  const endLine = artifact?.endLine ?? chain?.endLine ?? startLine;
  const lineBadge =
    startLine !== null
      ? `<span class="il-detail-line">${
          endLine && endLine > startLine
            ? `L${String(startLine).padStart(2, "0")}–${String(endLine).padStart(2, "0")}`
            : `L${String(startLine).padStart(2, "0")}`
        }</span>`
      : "";

  return `
    <div class="il-result-detail">
      ${bodyHtml}
      <div class="il-detail-meta">
        <div class="il-detail-meta-left">
          ${tagsHtml}
          ${provHtml}
        </div>
        ${lineBadge}
      </div>
    </div>
  `;
}

function renderResultSummaryHtml(item: QueryResultItem): string {
  const raw = (item.snippet || item.title).trim();
  if (raw.includes("->") || raw.includes("<->")) {
    const parts = raw.split(/\s*(<->|->)\s*/);
    const inner = parts
      .map((part) => {
        if (part === "->") return renderInlineArrowSvg(false);
        if (part === "<->") return renderInlineArrowSvg(true);
        const parsed = parseRef(part);
        return `<span>${escapeHtml(parsed ? humanRefLabel(parsed.canonical) : part)}</span>`;
      })
      .join("");
    return `<span class="il-res-chain">${inner}</span>`;
  }
  return escapeHtml(raw);
}

function renderHighlightedQueryHtml(query: string): string {
  const tokens = query.split(/(\s+)/);
  return tokens
    .map((tok, idx) => {
      if (!tok || /^\s+$/.test(tok)) return tok;
      const lower = tok.toLowerCase();
      if (idx === 0) {
        return `<span class="il-ql-tok il-ql-tok--target">${escapeHtml(tok)}</span>`;
      }
      if (lower === "where" || lower === "and" || lower === "or" || lower === "in" || tok === "=") {
        return `<span class="il-ql-tok il-ql-tok--op">${escapeHtml(tok)}</span>`;
      }
      if (lower === "ref" || lower === "tag" || lower === "by" || lower === "verified") {
        return `<span class="il-ql-tok il-ql-tok--field">${escapeHtml(tok)}</span>`;
      }
      if (tok.startsWith("#") || /^[A-Z]{2,4}(\.\d+)*$/.test(tok)) {
        return `<span class="il-ql-tok il-ql-tok--ref">${escapeHtml(tok)}</span>`;
      }
      if (lower.startsWith("ai:") || lower === "none") {
        return `<span class="il-ql-tok il-ql-tok--ai">${escapeHtml(tok)}</span>`;
      }
      if (lower.startsWith("human:")) {
        return `<span class="il-ql-tok il-ql-tok--human">${escapeHtml(tok)}</span>`;
      }
      return `<span class="il-ql-tok">${escapeHtml(tok)}</span>`;
    })
    .join("");
}

function renderHighlightedTokens(tokens: readonly HighlightToken[]): string {
  if (tokens.length === 0) return " ";
  return tokens
    .map((tok) => {
      const safe = escapeHtml(tok.text);
      if (tok.kind === "plain") return safe;
      return `<span class="il-tok-${tok.kind}">${safe}</span>`;
    })
    .join("");
}

function renderHighlightedLine(line: string): string {
  if (!line.trim()) return " ";
  return renderHighlightedTokens(tokenizeScriptLine(line));
}

function renderFoldDiagramSvg(stepIndex: number): string {
  const lines: string[] = [
    '<rect x="1.5" y="1.5" width="25" height="25" stroke="currentColor" stroke-width="1.2" opacity="0.6" />',
  ];
  if (stepIndex >= 0) {
    lines.push('<line x1="14" y1="1.5" x2="14" y2="26.5" stroke="currentColor" stroke-width="1" />');
  }
  if (stepIndex >= 1) {
    lines.push('<line x1="1.5" y1="14" x2="26.5" y2="14" stroke="currentColor" stroke-width="1" />');
  }
  if (stepIndex >= 2) {
    lines.push('<line x1="1.5" y1="1.5" x2="26.5" y2="26.5" stroke="currentColor" stroke-width="0.9" opacity="0.7" />');
  }
  if (stepIndex >= 3) {
    lines.push('<line x1="26.5" y1="1.5" x2="1.5" y2="26.5" stroke="currentColor" stroke-width="0.9" opacity="0.7" />');
  }
  if (stepIndex >= 4) {
    lines.push('<polygon points="14,3 25,14 14,25 3,14" stroke="currentColor" stroke-width="1" fill="rgba(195,61,41,0.12)" />');
  }
  return `<svg class="il-step-crease" viewBox="0 0 28 28" fill="none" aria-hidden="true">${lines.join("")}</svg>`;
}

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
  ensureLandingFonts();
  document.title = "Interleaf | Digital notes you can pass on";
  document.documentElement.classList.remove("theme-ink");
  document.documentElement.classList.add("il-landing-snap");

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
  let importFilename = activeImportSample.filename;
  let importInputText = activeImportSample.content;
  let exportViewMode: "leaf" | "markdown" = "leaf";
  let importFeedback = "";
  let importFeedbackKind: "info" | "error" = "info";
  let importFeedbackShowWorkbench = false;
  let youversionConfig: YouVersionServerConfig = {
    enabled: false,
    appKey: null,
    apiHost: "api.youversion.com",
  };
  let youversionBusy = false;
  const isLocalLandingHost =
    typeof window !== "undefined" &&
    (window.location.hostname.toLowerCase() === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "[::1]");
  let copyFeedback = "";

  const container = document.createElement("div");
  container.className = "il-landing";
  root.innerHTML = "";
  root.appendChild(container);

  container.innerHTML = `
    <section class="il-hero il-snap-section" aria-label="Interleaf overview and live workbench">
      <div class="il-sheet-left il-surface-vermilion">
        ${renderCreaseBackgroundSvg()}
        <header class="il-left-top">
          <a class="il-brand-link" href="/landing" aria-label="Interleaf home">
            ${renderBrandMarkSvg("hero")}
            <span class="il-brand-name">INTERLEAF</span>
          </a>
          <a class="il-mobile-reader-link" href="/">Open Reader</a>
        </header>

        <div class="il-left-main">
          <div class="il-hero-copy">
            <h1 class="il-hero-title">Digital notes you can pass on.</h1>
            <p class="il-hero-lead">
              The last home for your Bible annotations outside a physical Bible. One plain-text <code>.leaf</code> file—no lock-in, readable in a hundred years.
            </p>
            <div class="il-hero-actions">
              <button type="button" class="il-btn-primary" data-action="focus-workbench">Unfold a .leaf file</button>
              <a class="il-btn-outline-light" href="#portability">Import your notes</a>
            </div>
          </div>
        </div>

        <div class="il-left-footer">
          <span>Plain UTF-8 text</span>
          <span class="il-dot-sep" aria-hidden="true">·</span>
          <span>1,189 chapters offline</span>
          <span class="il-dot-sep" aria-hidden="true">·</span>
          <span>MIT open source</span>
        </div>
      </div>

      <div class="il-sheet-right il-surface-washi">
        <header class="il-right-top">
          <nav class="il-nav-links" aria-label="Page sections">
            <a class="il-nav-link" href="#one-file">One File</a>
            <a class="il-nav-link" href="#syntax">Syntax</a>
            <a class="il-nav-link" href="#queries">Queries</a>
            <a class="il-nav-link" href="/docs">Docs</a>
          </nav>
          <a class="il-btn-reader" href="/">Open Reader</a>
        </header>

        <div class="il-right-stage">
          <nav class="il-decade-rail" aria-label="Sixty-year study timeline" data-decade-rail></nav>

          <div class="il-workbench" id="workbench">
          <div class="il-script-pane" aria-label="Live synchronized .leaf plain-text file">
            <div class="il-script-meta">
              <div class="il-file-meta-group" data-file-meta>
                <strong>dylan-bible.leaf</strong>
                <span>Illustrative 60-yr file</span>
              </div>
              <div class="il-script-tools">
                <button type="button" class="il-script-btn" data-action="copy-leaf">Copy</button>
                <button type="button" class="il-script-btn" data-action="download-leaf">Download .leaf</button>
              </div>
            </div>
            <div class="il-script-code" role="region" aria-label="Live .leaf source code" tabindex="0" data-script-code></div>
          </div>

          <div class="il-ui-pane" aria-label="Interactive study and query workbench">
            <div class="il-qbuilder" aria-label="Visual query builder">
              <div class="il-qblocks-row">
                <div class="il-qblocks">
                  <select class="il-qselect" aria-label="What to show" data-qb-target></select>
                  <select class="il-qselect" aria-label="Passage scope" data-qb-scope></select>
                  <select class="il-qselect" aria-label="Author filter" data-qb-author></select>
                  <select class="il-qselect" aria-label="Tag filter" data-qb-tag></select>
                </div>
                <div class="il-qmeta">
                  <span class="il-query-count" data-query-count></span>
                  <button type="button" class="il-ql-toggle" data-action="toggle-ql-editor" aria-expanded="false">QL</button>
                </div>
              </div>
              <div class="il-ql-editor" data-ql-editor hidden>
                <input
                  type="text"
                  class="il-ql-input"
                  aria-label="Edit raw Interleaf query language expression"
                  spellcheck="false"
                  autocomplete="off"
                  data-ql-input
                />
                <button type="button" class="il-ql-toggle" data-action="reset-ql-editor">Reset</button>
              </div>
            </div>

            <div class="il-verse-stage" data-verse-stage></div>

            <div class="il-results-list" role="list" aria-label="Matching study artifacts" data-results-list></div>

            <div class="il-account-dock">
              <div class="il-inline-panel" data-create-guide hidden>
                <div class="il-inline-panel-head">
                  <span>Start your personal .leaf Bible with route.bible</span>
                  <button type="button" class="il-link-btn" data-action="close-create-guide">Close</button>
                </div>
                <p class="il-inline-panel-copy">
                  On the next screen, choose <strong>New here? Create a passkey</strong> or continue with Email, Apple, or Google. Your personal <code>.leaf</code> file will sync live right here and in Interleaf Reader.
                </p>
                <div class="il-inline-panel-actions">
                  <button type="button" class="il-btn-compose" data-action="rb-oauth">Continue to route.bible →</button>
                  <button type="button" class="il-link-btn" data-action="rb-oauth">Already have an account? Sign in</button>
                </div>
              </div>

              <form class="il-inline-panel" data-note-composer hidden>
                <div class="il-inline-panel-head">
                  <span data-composer-title>Add a live margin note</span>
                  <button type="button" class="il-link-btn" data-action="close-composer">Cancel</button>
                </div>
                <div class="il-compose-grid">
                  <input
                    type="text"
                    class="il-compose-input il-compose-input--mono"
                    name="ref"
                    placeholder="Romans 8:1-2 or John 3:16"
                    aria-label="Bible verse reference"
                    required
                    data-compose-ref
                  />
                  <input
                    type="text"
                    class="il-compose-input il-compose-input--mono"
                    name="tag"
                    placeholder="#tag (optional)"
                    aria-label="Optional tag"
                    data-compose-tag
                  />
                </div>
                <div class="il-compose-row-bottom">
                  <input
                    type="text"
                    class="il-compose-input"
                    name="body"
                    placeholder="Write a margin note to store directly in plain text…"
                    aria-label="Margin note text"
                    required
                    data-compose-body
                  />
                  <button type="submit" class="il-btn-compose">Save to .leaf</button>
                </div>
                <div class="il-inline-notice" data-composer-error data-kind="error" hidden></div>
              </form>

              <div class="il-inline-notice" data-auth-notice hidden></div>
              <div class="il-inline-notice" data-copy-status aria-live="polite" hidden></div>
            </div>
          </div>
        </div>
        </div>

        <div class="il-right-footer il-account-bar" data-account-bar></div>
      </div>
    </section>

    <main>
      <section class="il-section il-snap-section il-surface-paper" id="one-file">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">A worn paper Bible passes down. Most Bible apps do not.</h2>
            <p class="il-sub">
              One plain-text file you own outright—readable decades from now.
            </p>
          </div>

          <div class="il-onefile-grid">
            <div class="il-contrast-table" role="table" aria-label="Cloud Bible apps versus Interleaf .leaf file">
              <div class="il-contrast-row il-contrast-row--head" role="row">
                <span class="il-contrast-col-theirs" role="columnheader">Closed Bible Apps</span>
                <span class="il-contrast-col-ours" role="columnheader">One .leaf File</span>
              </div>
              <div class="il-contrast-row" role="row">
                <span class="il-contrast-col-theirs" role="cell">Locked behind logins &amp; cloud DBs.</span>
                <span class="il-contrast-col-ours" role="cell">One ~1–2 MB plain-text file for decades of notes.</span>
              </div>
              <div class="il-contrast-row" role="row">
                <span class="il-contrast-col-theirs" role="cell">App shuts down; notes break.</span>
                <span class="il-contrast-col-ours" role="cell">Opens in any editor, Git, or future app.</span>
              </div>
              <div class="il-contrast-row" role="row">
                <span class="il-contrast-col-theirs" role="cell">Tied to one licensed translation.</span>
                <span class="il-contrast-col-ours" role="cell">Anchored to canonical verse coordinates.</span>
              </div>
              <div class="il-contrast-row" role="row">
                <span class="il-contrast-col-theirs" role="cell">Cannot hand down to children.</span>
                <span class="il-contrast-col-ours" role="cell">Pass one file; they add their own notes beside yours.</span>
              </div>
            </div>

            <div class="il-timeline-panel">
              <div class="il-timeline-head">Sixty years, one file</div>
              <div class="il-timeline-steps" role="group" aria-label="Generational timeline" data-timeline-steps></div>
              <div class="il-timeline-detail" data-timeline-detail></div>
            </div>
          </div>
        </div>
      </section>

      <section class="il-section il-snap-section il-surface-washi" id="syntax">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Simple syntax anyone can read in sixty seconds.</h2>
            <p class="il-sub">
              Plain text anyone can read in any editor.
            </p>
          </div>

          <div class="il-anatomy-grid">
            <div class="il-anatomy-list" role="group" aria-label="Syntax constructs" data-anatomy-list></div>
            <div class="il-anatomy-detail" data-anatomy-detail></div>
          </div>
        </div>
      </section>

      <section class="il-section il-snap-section il-surface-paper" id="queries">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Query decades of notes without a database.</h2>
            <p class="il-sub">
              Local Rust + WASM queries across highlights, notes, tags, and authors.
            </p>
          </div>

          <div class="il-queries-layout">
            <div class="il-facts-panel">
              <div class="il-panel-head">Local engine</div>
              <ul class="il-facts-list">
                <li>
                  <span class="il-fact-val">~100 ms</span>
                  <span class="il-fact-desc">Parse 20,000 notes locally in WASM.</span>
                </li>
                <li>
                  <span class="il-fact-val">0 databases</span>
                  <span class="il-fact-desc">Plain UTF-8 file queried directly offline.</span>
                </li>
                <li>
                  <span class="il-fact-val">0 dependencies</span>
                  <span class="il-fact-desc">Std-only Rust core; core format rebuildable in a weekend.</span>
                </li>
                <li>
                  <span class="il-fact-val">Open spec</span>
                  <span class="il-fact-desc">Public grammar and cross-language conformance suite.</span>
                </li>
              </ul>
            </div>

            <div class="il-query-panel" data-query-recipes></div>
          </div>
        </div>
      </section>

      <section class="il-section il-snap-section il-surface-washi" id="portability">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Bring your highlights. Leave anytime.</h2>
            <p class="il-sub">
              Convert exports locally in WASM, import from YouVersion, or sync straight to route.bible.
            </p>
          </div>

          <div class="il-port-bar">
            <div class="il-port-tabs il-port-tabs--sources" role="group" aria-label="Sample import sources" data-import-tabs></div>
            <div class="il-port-tabs il-port-tabs--outputs" role="group" aria-label="Output format" data-export-tabs>
              <button type="button" class="il-preset-btn" data-export-mode="leaf" aria-pressed="true">.leaf</button>
              <button type="button" class="il-preset-btn" data-export-mode="markdown" aria-pressed="false">Markdown</button>
            </div>
          </div>

          <div class="il-port-grid">
            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-import-filename></span>
                <div class="il-port-head-actions">
                  <button
                    type="button"
                    class="il-mini-action"
                    data-action="connect-youversion"
                    data-yv-connect-btn
                    title="One-time OAuth import of your YouVersion notes and chapter highlights. Token is discarded immediately."
                    hidden
                  >${renderYouVersionConnectIconSvg()}<span data-yv-connect-label>Connect YouVersion</span></button>
                  <input
                    type="file"
                    accept=".json,.csv,.tsv,.md,.markdown,.html,.htm,.jsonl,.txt,.leaf"
                    hidden
                    data-import-file-input
                  />
                  <button type="button" class="il-mini-action" data-action="upload-import-file">${renderUploadIconSvg()}Upload file</button>
                </div>
              </div>
              <textarea
                class="il-port-textarea"
                aria-label="Source highlights or notes to convert into .leaf"
                spellcheck="false"
                data-import-input
              ></textarea>
              <div class="il-port-stats">
                <span>Local in WASM · paste or drop any export</span>
                <button type="button" class="il-link-btn" data-action="reset-import-sample">Reset</button>
              </div>
            </div>

            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-export-filename>converted-study.leaf</span>
                <div class="il-port-head-actions">
                  <button type="button" class="il-link-btn" data-action="copy-converted">Copy</button>
                  <button type="button" class="il-mini-action" data-action="download-converted">${renderDownloadIconSvg()}Download</button>
                </div>
              </div>
              <pre class="il-port-output" data-port-output></pre>
              <div class="il-port-stats" data-port-stats></div>
            </div>
          </div>
          <div class="il-inline-notice il-port-notice" data-port-notice hidden></div>
        </div>
      </section>

      <div class="il-close-snap">
      <section class="il-provenance-band il-surface-vermilion" aria-label="Strict human and AI provenance">
        <div class="il-prov-grid">
          <div>
            <h2 class="il-prov-title">Your children always know which notes were yours.</h2>
            <p class="il-prov-copy">
              Every line declares its author. AI drafts stay <code>proposed</code> until you stamp <code>verified</code>—preserving attribution.
            </p>
          </div>

          <div class="il-prov-specimen" data-prov-specimen></div>
        </div>
      </section>
    </main>

    <footer class="il-footer il-surface-paper">
      <div class="il-footer-inner">
        <div class="il-footer-brand">
          <a class="il-brand-link" href="/landing">
            ${renderBrandMarkSvg("footer")}
            <span class="il-brand-name">INTERLEAF</span>
          </a>
          <p class="il-footer-note">
            Named after historic interleaved Bibles. MIT open source · DPS Labs.
          </p>
        </div>

        <div class="il-footer-actions">
          <a class="il-btn-vermilion" href="/">Open Web Reader</a>
          <nav class="il-footer-links" aria-label="Project links">
            <a href="/SPEC.md">Specification (SPEC.md)</a>
            <a href="/docs">Documentation</a>
            <a href="/examples/romans-8-study.leaf">Sample .leaf File</a>
            <a href="https://github.com/dpshde/interleaf" rel="noreferrer">GitHub</a>
          </nav>
        </div>
      </div>
    </footer>
      </div>
  `;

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
  const yvConnectBtnEl = container.querySelector<HTMLButtonElement>("[data-yv-connect-btn]")!;
  const yvConnectLabelEl = container.querySelector<HTMLElement>("[data-yv-connect-label]")!;
  const importFileInputEl = container.querySelector<HTMLInputElement>("[data-import-file-input]")!;
  const importInputEl = container.querySelector<HTMLTextAreaElement>("[data-import-input]")!;
  const exportFilenameEl = container.querySelector<HTMLElement>("[data-export-filename]")!;
  const portOutputEl = container.querySelector<HTMLElement>("[data-port-output]")!;
  const portStatsEl = container.querySelector<HTMLElement>("[data-port-stats]")!;
  const portNoticeEl = container.querySelector<HTMLElement>("[data-port-notice]")!;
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
  const demoLineByMatch = new Map<string, string>();
  for (const fold of DECADE_FOLDS) {
    const line = demoLines.find((l) => l.includes(fold.highlightLineMatch));
    if (line) demoLineByMatch.set(fold.highlightLineMatch, renderHighlightedLine(line.trim()));
  }

  let lastAccountIdentity = "";
  let railBtnEls: HTMLButtonElement[] = [];
  let stepCellEls: HTMLButtonElement[] = [];
  let lastDetailFoldIndex = -1;
  let lastRenderedVerseKey = "";
  let lastOptionsSource: string | null = null;
  let lastRenderedScriptSource: string | null = null;
  let scriptLineEls: HTMLElement[] = [];
  let prevHotLines = new Set<number>();
  let prevFocusLines = new Set<number>();
  let scriptScrollRaf: number | null = null;

  let anatomyRowEls: HTMLButtonElement[] = [];
  let anatomyInitialized = false;
  let anatomyInputWrapEl: HTMLElement | null = null;
  let anatomyAfterEl: HTMLElement | null = null;
  let anatomyLiveTagEl: HTMLElement | null = null;
  let lastAnatomyInputKind: "single" | "multi" | null = null;

  let queryPanelInitialized = false;
  let queryTabEls: HTMLButtonElement[] = [];
  let queryMetaEl: HTMLElement | null = null;
  let queryExprCodeEl: HTMLElement | null = null;
  let queryOpenBtnEl: HTMLButtonElement | null = null;
  let queryCaptionEl: HTMLElement | null = null;
  let queryHitsEl: HTMLElement | null = null;

  let importTabEls: HTMLButtonElement[] = [];
  const exportTabEls = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-export-mode]"));
  const portCache = new Map<
    string,
    { ok: true; filename: string; isHtml: boolean; output: string; format: string; marks: number; notes: number } | { ok: false; message: string }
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
      accountBarEl.innerHTML = `
        <div class="il-account-left">
          <span class="il-live-pill" title="Interactive live workbench — sign in with route.bible to sync your own .leaf">
            <span class="il-sync-dot" data-state="connected" aria-hidden="true"></span>
            <span>Live · route.bible</span>
          </span>
          <button type="button" class="il-bar-btn" data-action="rb-oauth">Sign in</button>
          <button type="button" class="il-bar-btn il-bar-btn--soft" data-action="open-create-guide">Create account</button>
        </div>
        <div class="il-account-actions">
          <button type="button" class="il-btn-compose" data-action="toggle-composer">+ Note</button>
        </div>
      `;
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
      selectFold(next, true);
    }, 5500);
  }

  function renderDecades(): void {
    const current = DECADE_FOLDS[activeFoldIndex] ?? DECADE_FOLDS[3];
    const autoVal = autoCycleEnabled ? "true" : "false";

    if (railBtnEls.length === 0) {
      railEl.innerHTML = DECADE_FOLDS.map(
        (fold, idx) => `
          <button
            type="button"
            class="il-decade-btn"
            data-fold-index="${idx}"
            data-auto="${autoVal}"
            aria-pressed="${idx === activeFoldIndex ? "true" : "false"}"
            title="${escapeHtml(fold.year)} — ${escapeHtml(fold.label)}"
          >
            <span class="il-decade-num">${fold.index}</span>
            <span class="il-decade-year">${fold.year}</span>
            <span class="il-decade-short">${escapeHtml(fold.label)}</span>
            <span class="il-decade-bar" aria-hidden="true"><span class="il-decade-bar-fill"></span></span>
          </button>
        `,
      ).join("");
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
      timelineStepsEl.innerHTML = DECADE_FOLDS.map(
        (fold, idx) => `
          <button
            type="button"
            class="il-step-cell"
            data-fold-index="${idx}"
            aria-pressed="${idx === activeFoldIndex ? "true" : "false"}"
          >
            ${renderFoldDiagramSvg(idx)}
            <span class="il-step-num">${fold.index}</span>
            <span class="il-step-year">${fold.year}</span>
            <span class="il-step-label">${escapeHtml(fold.label)}</span>
          </button>
        `,
      ).join("");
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
      const highlightedSnippet = demoLineByMatch.get(current.highlightLineMatch) ?? "";
      timelineDetailEl.innerHTML = `
        <div class="il-timeline-detail-top">
          <div class="il-timeline-detail-meta">
            <span>${current.index} · ${current.year}</span>
            <span>${escapeHtml(formatActorDisplay(current.actor))}</span>
            <span>${escapeHtml(humanRefLabel(current.ref))}</span>
          </div>
          <button type="button" class="il-link-btn" data-action="inspect-fold-top">Open in workbench ↑</button>
        </div>
        <p class="il-timeline-detail-text">${escapeHtml(current.summary)}</p>
        ${highlightedSnippet ? `<code class="il-timeline-snippet">${highlightedSnippet}</code>` : ""}
      `;
    }
  }

  function renderVerseStage(_doc: ParsedDocument, items: readonly QueryResultItem[]): void {
    const snippet = VERSE_SNIPPETS[activeRef] ?? VERSE_SNIPPETS["ROM.8.1-2"];
    const hlActive = activeRef === "ROM.8.1-2" || activeRef === "ROM.8" ? hasHighlightOnRom81() : true;
    const verseKey = `${snippet.ref}|${hlActive ? "1" : "0"}`;
    if (verseKey === lastRenderedVerseKey) return;
    lastRenderedVerseKey = verseKey;

    let verseHtml = escapeHtml(snippet.text);
    if (snippet.highlightPhrase && hlActive) {
      const escapedPhrase = escapeHtml(snippet.highlightPhrase);
      const cls = snippet.highlightStyle === "blue" ? "il-hl il-hl-blue" : "il-hl il-hl-gold";
      verseHtml = verseHtml.replace(escapedPhrase, `<mark class="${cls}">${escapedPhrase}</mark>`);
    }

    verseStageEl.innerHTML = `
      <div class="il-verse-head">
        <span class="il-verse-title">
          <span>${escapeHtml(snippet.title)}</span>
          <span class="il-verse-tr">${escapeHtml(snippet.translation)}</span>
        </span>
      </div>
      <p class="il-verse-text">${verseHtml}</p>
    `;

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
      if (art.quote && baseVerse.toLowerCase().includes(art.quote.toLowerCase())) {
        const idx = baseVerse.toLowerCase().indexOf(art.quote.toLowerCase());
        const exact = baseVerse.slice(idx, idx + art.quote.length);
        renderedVerse =
          escapeHtml(baseVerse.slice(0, idx)) +
          `<mark class="${styleCls}">${escapeHtml(exact)}</mark>` +
          escapeHtml(baseVerse.slice(idx + art.quote.length));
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
      anatomyListEl.innerHTML = SYNTAX_ANATOMY.map(
        (item) => `
          <button
            type="button"
            class="il-anatomy-row"
            data-anatomy-id="${item.id}"
            aria-pressed="${item.id === active.id ? "true" : "false"}"
          >
            <span class="il-anatomy-token">${escapeHtml(item.token)}</span>
            <span class="il-anatomy-desc">${escapeHtml(item.plainEnglish)}</span>
          </button>
        `,
      ).join("");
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
      const tabsHtml = QUERY_PRESETS.map(
        (preset) => `
          <button
            type="button"
            class="il-qtab-btn"
            aria-pressed="${preset.id === activePreset.id ? "true" : "false"}"
            data-select-recipe="${escapeHtml(preset.id)}"
          >${escapeHtml(preset.label)}</button>
        `,
      ).join("");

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
        (sample.id === "youversion" && importFilename === "youversion-account.json"));

    if (importTabEls.length === 0) {
      importTabsEl.innerHTML = IMPORT_SAMPLES.map(
        (sample) => `
          <button
            type="button"
            class="il-preset-btn"
            data-import-sample="${sample.id}"
            aria-pressed="${isSampleActive(sample) ? "true" : "false"}"
          >${escapeHtml(sample.label)}</button>
        `,
      ).join("");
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
            : converted.source
                .split("\n")
                .map((l) => renderHighlightedLine(l))
                .join("\n"),
          format: converted.format,
          marks: converted.importedMarks,
          notes: converted.importedNotes,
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
      portStatsEl.innerHTML = `
        <span>${escapeHtml(cached.format)} · ${marksLbl} · ${notesLbl}</span>
        ${importCta}
      `;
    } else {
      exportFilenameEl.textContent = "conversion-note";
      portOutputEl.textContent = cached.message;
      portStatsEl.innerHTML = `<span>Waiting for valid input</span>`;
    }

    if (importFeedback) {
      portNoticeEl.hidden = false;
      portNoticeEl.dataset.kind = importFeedbackKind;
      const wbAction = importFeedbackShowWorkbench
        ? `<button type="button" class="il-link-btn" data-action="view-imported-top">View in workbench ↑</button>`
        : "";
      portNoticeEl.innerHTML = `
        <span>${escapeHtml(importFeedback)}</span>
        <span class="il-account-actions">
          ${wbAction}
          <button type="button" class="il-link-btn" data-action="dismiss-import-notice">Dismiss</button>
        </span>
      `;
    } else {
      portNoticeEl.hidden = true;
      portNoticeEl.innerHTML = "";
    }
  }

  // Event delegation
  container.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const readerLink = target.closest<HTMLAnchorElement>('a[href="/"]');
    if (
      readerLink &&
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
        selectFold(idx, true);
      }
      return;
    }

    const recipeBtn = target.closest<HTMLElement>("[data-run-recipe]");
    if (recipeBtn?.dataset.runRecipe) {
      stopAutoCycle();
      applyQueryPresetToBlocks(recipeBtn.dataset.runRecipe);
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
      return;
    }

    const actionEl = target.closest<HTMLElement>("[data-action]");
    const action = actionEl?.dataset.action;
    if (action) {
      if (action === "focus-workbench") {
        document.getElementById("workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
        qbTargetEl.focus();
      } else if (action === "toggle-ql-editor") {
        stopAutoCycle();
        qlEditorOpen = !qlEditorOpen;
        if (qlEditorOpen && customQlQuery === null) {
          qlInputEl.value = composeQueryFromBlocks();
        }
        renderWorkbench(false);
        if (qlEditorOpen) {
          qlInputEl.focus();
          qlInputEl.setSelectionRange(qlInputEl.value.length, qlInputEl.value.length);
        }
      } else if (action === "reset-ql-editor") {
        customQlQuery = null;
        qlEditorOpen = false;
        renderWorkbench(false);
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
          accountGrant = null;
          personalSource = null;
          accountStatus = "disconnected";
          sourceMode = "demo";
          applyQueryPresetToBlocks(QUERY_PRESETS[0].query);
          renderAccountUi();
          renderWorkbench(false);
          setStatus("Signed out of route.bible.");
        });
      } else if (action === "mode-personal") {
        sourceMode = "personal";
        qbTarget = "notes";
        qbScope = "";
        qbAuthor = "";
        qbTag = "";
        renderAccountUi();
        renderWorkbench(false);
      } else if (action === "mode-demo") {
        sourceMode = "demo";
        applyQueryPresetToBlocks(QUERY_PRESETS[0].query);
        renderAccountUi();
        renderWorkbench(false);
      } else if (action === "toggle-composer") {
        stopAutoCycle();
        composerOpen = !composerOpen;
        createGuideOpen = false;
        composerError = null;
        renderAccountUi();
        if (composerOpen) {
          composeRefEl.value = humanRefLabel(activeRef);
          composeBodyEl.focus();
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
        toggleRom81Highlight();
      } else if (action === "verify-ai") {
        stopAutoCycle();
        const ln = Number(actionEl?.dataset.verifyLine);
        verifyAiArtifact(parseDocument(getActiveSource()), Number.isFinite(ln) && ln > 0 ? ln : null);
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
      } else if (action === "copy-converted") {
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
      } else if (action === "connect-youversion") {
        stopAutoCycle();
        if (youversionBusy) return;
        if (!youversionConfig.enabled) {
          const redirectUri = `${window.location.origin}/landing`;
          importFeedbackKind = "info";
          importFeedbackShowWorkbench = false;
          importFeedback = `Set YOUVERSION_APP_KEY on the server and register ${redirectUri} at platform.youversion.com to enable live OAuth import, or paste/upload an export below.`;
          renderPortability();
          return;
        }
        youversionBusy = true;
        importFeedbackKind = "info";
        importFeedbackShowWorkbench = false;
        importFeedback =
          "Redirecting to YouVersion for one-time notes and highlights import… Interleaf only reads your data and discards the token immediately.";
        renderPortability();
        void startYouVersionOAuthImport({
          redirectPath: "/landing",
          config: youversionConfig,
        }).then((res) => {
          if (!res.ok) {
            youversionBusy = false;
            importFeedbackKind = "error";
            importFeedbackShowWorkbench = false;
            importFeedback = res.error ?? "Could not start YouVersion sign-in.";
            renderPortability();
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
        renderPortability();
      } else if (action === "import-to-account") {
        if (!accountGrant) return;
        try {
          const converted = importToLeaf(importInputText, {
            format: "auto",
            filename: importFilename,
            by: userHandleFor(accountGrant),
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
          importFeedback =
            added > 0
              ? `Imported ${added} ${added === 1 ? "artifact" : "artifacts"} into ${accountGrant.userName}'s route.bible .leaf.`
              : hasChanges
                ? `Updated existing entries in ${accountGrant.userName}'s route.bible .leaf.`
                : `Those entries are already in ${accountGrant.userName}'s .leaf.`;
          setStatus(importFeedback);
          renderAccountUi();
          renderWorkbench(true);
        } catch (err) {
          importFeedbackKind = "error";
          importFeedbackShowWorkbench = false;
          importFeedback = err instanceof Error ? err.message : "Could not import this file.";
          renderPortability();
        }
      } else if (action === "signin-and-import") {
        stopAutoCycle();
        try {
          const converted = importToLeaf(importInputText, {
            format: "auto",
            filename: importFilename,
            by: "human:reader",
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
      } else if (action === "view-imported-top" || action === "inspect-fold-top") {
        if (isDesktopSnapActive()) {
          snapToStop(0);
        } else {
          document.getElementById("workbench")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        qbTargetEl.focus();
      } else if (action === "dismiss-import-notice") {
        importFeedback = "";
        renderPortability();
      } else if (action === "reset-anatomy-draft") {
        const active = SYNTAX_ANATOMY.find((item) => item.id === activeAnatomyId) ?? SYNTAX_ANATOMY[0];
        anatomyDraftText = active.sampleLine;
        renderSyntaxAnatomy();
      } else if (action === "toggle-prov-demo") {
        provDemoVerified = !provDemoVerified;
        renderProvenanceDemo();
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
      updateAnatomyPreview();
      return;
    }

    const selectRecipeEl = target.closest<HTMLElement>("[data-select-recipe]");
    if (selectRecipeEl?.dataset.selectRecipe) {
      activeRecipeId = selectRecipeEl.dataset.selectRecipe;
      renderQueryRecipes();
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
      renderWorkbench(true);
      return;
    }

    const anatomyBtn = target.closest<HTMLElement>("[data-anatomy-id]");
    if (anatomyBtn?.dataset.anatomyId) {
      activeAnatomyId = anatomyBtn.dataset.anatomyId;
      const active = SYNTAX_ANATOMY.find((item) => item.id === activeAnatomyId) ?? SYNTAX_ANATOMY[0];
      anatomyDraftText = active.sampleLine;
      renderSyntaxAnatomy();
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
        renderPortability();
      }
      return;
    }

    const exportTab = target.closest<HTMLElement>("[data-export-mode]");
    if (exportTab?.dataset.exportMode === "leaf" || exportTab?.dataset.exportMode === "markdown") {
      exportViewMode = exportTab.dataset.exportMode;
      renderPortability();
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
      renderWorkbench(true);
      return;
    }
    const selectRecipeEl = target?.closest<HTMLElement>("[data-select-recipe]");
    if (selectRecipeEl?.dataset.selectRecipe) {
      ev.preventDefault();
      activeRecipeId = selectRecipeEl.dataset.selectRecipe;
      renderQueryRecipes();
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
    const res = getCachedQuery(getActiveSource(), composeQueryFromBlocks());
    if (res.ok && res.items[0]) {
      activeRef = res.items[0].ref;
      activeSourceLine = res.items[0].sourceLine ?? null;
    }
    renderDecades();
    renderWorkbench(true);
  };

  qbTargetEl.addEventListener("change", handleBlockChange);
  qbScopeEl.addEventListener("change", handleBlockChange);
  qbAuthorEl.addEventListener("change", handleBlockChange);
  qbTagEl.addEventListener("change", handleBlockChange);

  qlInputEl.addEventListener("input", () => {
    stopAutoCycle();
    customQlQuery = qlInputEl.value;
    renderDecades();
    renderWorkbench(false);
  });

  anatomyDetailEl.addEventListener("input", (ev) => {
    const input = (ev.target as HTMLElement | null)?.closest<HTMLInputElement | HTMLTextAreaElement>("[data-anatomy-input]");
    if (!input) return;
    anatomyDraftText = input.value;
    updateAnatomyPreview();
  });

  importInputEl.addEventListener("input", () => {
    importInputText = importInputEl.value;
    importFeedback = "";
    renderPortability();
  });

  const loadUploadedFile = (file: File): void => {
    void file.text().then((text) => {
      importFilename = file.name;
      importInputText = text;
      importFeedback = "";
      renderPortability();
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

  // Weighted full-section snap controller on desktop (>= 1024px & >= 660px)
  const snapStops = Array.from(
    container.querySelectorAll<HTMLElement>(".il-snap-section, .il-close-snap"),
  );
  let snapOffsets: number[] = [];
  const refreshSnapOffsets = () => {
    snapOffsets = snapStops.map((el) => el.offsetTop);
  };
  refreshSnapOffsets();
  window.addEventListener("resize", refreshSnapOffsets, { passive: true });

  let snapIndex = 0;
  let snapAnimating = false;
  let snapLockUntil = 0;
  let snapRaf: number | null = null;
  let wheelAccum = 0;
  let wheelResetTimer: number | null = null;

  function isDesktopSnapActive(): boolean {
    return window.innerWidth > 1120 && window.innerHeight >= 660;
  }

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

  function snapToStop(targetIdx: number): void {
    const clamped = Math.max(0, Math.min(snapStops.length - 1, targetIdx));
    const endY = snapOffsets[clamped] ?? snapStops[clamped]?.offsetTop;
    if (endY === undefined) return;

    snapIndex = clamped;
    const startY = container.scrollTop;
    if (Math.abs(endY - startY) < 2) return;

    if (snapRaf !== null) {
      window.cancelAnimationFrame(snapRaf);
      snapRaf = null;
    }

    if (prefersReducedMotion) {
      container.scrollTop = endY;
      return;
    }

    snapAnimating = true;
    const duration = 520;
    snapLockUntil = performance.now() + 640;
    wheelAccum = 0;
    const prevSnap = container.style.scrollSnapType;
    container.style.scrollSnapType = "none";

    // Start moving on this exact frame so there is zero perceived lag
    const t0 = performance.now() - 16;
    const easeOutQuart = (t: number) => 1 - Math.pow(1 - t, 4);

    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - t0) / duration));
      container.scrollTop = startY + (endY - startY) * easeOutQuart(p);
      if (p < 1) {
        snapRaf = window.requestAnimationFrame(step);
      } else {
        container.scrollTop = endY;
        container.style.scrollSnapType = prevSnap;
        snapAnimating = false;
        snapRaf = null;
      }
    };
    container.scrollTop = startY + (endY - startY) * easeOutQuart(16 / duration);
    snapRaf = window.requestAnimationFrame(step);
  }

  function findIsolatedScrollable(target: HTMLElement | null): HTMLElement | null {
    // Zero-reflow selector check (no getComputedStyle during 120Hz wheel events)
    const dedicated = target?.closest<HTMLElement>(
      ".il-script-code, .il-port-textarea, .il-port-output, .il-anatomy-input",
    );
    if (dedicated) return dedicated;

    const overflowable = target?.closest<HTMLElement>(
      ".il-ui-pane, .il-anatomy-after, .il-recipe-preview",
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
        if ((ev.deltaY < 0 && atTop) || (ev.deltaY > 0 && atBottom)) {
          ev.preventDefault();
        }
        return;
      }

      if (target?.closest(".il-script-pane")) {
        ev.preventDefault();
        return;
      }

      if (!isDesktopSnapActive()) return;
      if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;

      ev.preventDefault();

      const now = performance.now();
      if (snapAnimating || now < snapLockUntil) {
        wheelAccum = 0;
        return;
      }

      // Reset accumulator if scroll direction flips
      if (wheelAccum !== 0 && Math.sign(ev.deltaY) !== Math.sign(wheelAccum)) {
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
      const idx = snapStops.indexOf(targetEl);
      if (idx >= 0) {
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
      snapIndex = currentNearestStop();
      snapToStop(snapIndex + 1);
    } else if (ev.key === "ArrowUp" || ev.key === "PageUp") {
      ev.preventDefault();
      snapIndex = currentNearestStop();
      snapToStop(snapIndex - 1);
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

  function focusPortabilitySection(): void {
    const portIdx = snapStops.findIndex((el) => el.id === "portability");
    if (isDesktopSnapActive() && portIdx >= 0) {
      snapToStop(portIdx);
    } else {
      document.getElementById("portability")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
      focusPortabilitySection();

      if (cb.kind === "error") {
        importFeedbackKind = "error";
        importFeedbackShowWorkbench = false;
        importFeedback = cb.message;
        renderPortability();
      } else {
        youversionBusy = true;
        importFeedbackKind = "info";
        importFeedbackShowWorkbench = false;
        importFeedback = "Importing your notes and highlights from YouVersion… Token will be discarded on completion.";
        renderPortability();

        const res = await completeYouVersionImport({
          code: cb.code,
          codeVerifier: cb.codeVerifier,
          redirectUri: cb.redirectUri,
          grantedPermissions: cb.grantedPermissions,
        });
        youversionBusy = false;

        if (!res.ok) {
          importFeedbackKind = "error";
          importFeedbackShowWorkbench = false;
          importFeedback = res.error;
          renderPortability();
        } else {
          const data = res.data;
          const who = data.user.name ? ` (${data.user.name})` : "";
          const warnTail = data.warnings.length > 0 ? ` ${data.warnings[0]}` : "";
          if (data.notes.length > 0 || data.highlights.length > 0) {
            importFilename = "youversion-account.json";
            importInputText = formatYouVersionImportJson(data);
            const noteCount = `${data.notes.length} ${data.notes.length === 1 ? "note" : "notes"}`;
            const hlPart =
              data.highlights.length > 0
                ? ` and ${data.highlights.length} ${data.highlights.length === 1 ? "highlight" : "highlights"}`
                : "";
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = false;
            importFeedback = `Imported ${noteCount}${hlPart} from YouVersion${who} · token discarded.${warnTail}`;
          } else {
            importFeedbackKind = "info";
            importFeedbackShowWorkbench = false;
            importFeedback = `Connected to YouVersion${who}, but no notes were found on this account · token discarded.${warnTail}`;
          }
          renderPortability();
        }
      }
    }

    const cfg = await fetchYouVersionConfig();
    youversionConfig = cfg;
    renderPortability();
  }

  renderAccountUi();
  renderDecades();
  renderWorkbench();
  renderSyntaxAnatomy();
  renderQueryRecipes();
  renderPortability();
  renderProvenanceDemo();
  startAutoCycle();
  void initYouVersionImport();
  void initAccountSession();

  return {
    pause() {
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
      document.documentElement.classList.add("il-landing-snap");
      refreshSnapOffsets();
      startAutoCycle();
    },
  };
}
