import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { tokenizeScript, tokenizeScriptLine, type HighlightToken } from "../core/highlight";
import {
  bookDisplayName,
  buildLibraryReaderHref,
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
import type { Artifact, ChainDef } from "../core/parser";
import type { QueryResultItem } from "../core/query";
import {
  DECADE_FOLDS,
  IMPORT_SAMPLES,
  QUERY_PRESETS,
  SYNTAX_ANATOMY,
  type DecadeFold,
  type VerseSnippet,
} from "./sample-data";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderBrandMarkSvg(idSuffix = "hero", className = "il-brand-mark"): string {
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

export function renderCreaseBackgroundSvg(): string {
  return `<svg class="il-crease-svg" viewBox="0 0 720 900" preserveAspectRatio="none" aria-hidden="true">
    <line x1="360" y1="0" x2="360" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="0" y1="68" x2="720" y2="68" stroke="rgba(248,246,231,0.16)" stroke-width="1" />
    <line x1="0" y1="0" x2="720" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="720" y1="0" x2="0" y2="900" stroke="rgba(248,246,231,0.1)" stroke-width="1" />
    <line x1="360" y1="0" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
    <line x1="360" y1="900" x2="720" y2="450" stroke="rgba(248,246,231,0.08)" stroke-width="1" />
  </svg>`;
}

export function renderInlineArrowSvg(bidirectional = false): string {
  return bidirectional
    ? `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M3.5 2L1 5l2.5 3M10.5 2L13 5l-2.5 3M1.5 5h11" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    : `<svg class="il-res-arrow" viewBox="0 0 14 10" fill="none" aria-hidden="true"><path d="M8.5 2L12 5l-3.5 3M1.5 5h10" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderUploadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 9.5V2.5M4 5.25L7 2.25l3 3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderDownloadIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 2.25v7M4 6.5L7 9.5l3-3M2.25 11.25h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCopyIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="4.75" y="4.75" width="7" height="7" rx="1.25" stroke="currentColor" stroke-width="1.35"/><path d="M9.25 4.75V3.5a1.25 1.25 0 0 0-1.25-1.25H3.5A1.25 1.25 0 0 0 2.25 3.5V8a1.25 1.25 0 0 0 1.25 1.25h1.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCheckIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.75 7.25 5.5 10l5.75-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCodeIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M4.5 4.25 1.75 7 4.5 9.75M9.5 4.25 12.25 7 9.5 9.75M7.75 2.75 6.25 11.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderArrowUpRightIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M4 10 10 4M5.25 4H10v4.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCloseIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3.5 3.5 10.5 10.5M10.5 3.5 3.5 10.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg>`;
}

export function renderResetIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 4.5H5.75V1.75M3.3 4.5A4.75 4.75 0 1 1 2.75 8.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderArrowUpIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 11V3M3.75 6.25 7 3l3.25 3.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderYouVersionConnectIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 2.5h5.75A1.75 1.75 0 0 1 10.5 4.25v7.25H4.25A1.25 1.25 0 0 1 3 10.25V2.5Zm0 7.75h7.5M5.25 5.25h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderCaptureMicIconSvg(): string {
  return `<svg class="il-btn-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="4.75" y="1.75" width="4.5" height="6.5" rx="2.25" stroke="currentColor" stroke-width="1.35"/><path d="M2.75 6.75a4.25 4.25 0 0 0 8.5 0M7 11v1.5M5 12.5h4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>`;
}

export function renderImportSourceLogoSvg(sampleId: string): string {
  switch (sampleId) {
    case "capture":
      return `<svg class="il-port-source-logo" viewBox="16 8 68 82" fill="none" aria-hidden="true"><g transform="rotate(14 50 50)" fill="currentColor"><path d="M36 15a3 3 0 0 1 3-3h22a3 3 0 0 1 3 3v3.7a1.8 1.8 0 0 1-1.8 1.8H37.8a1.8 1.8 0 0 1-1.8-1.8Z"/><path d="M48.4 85.4 48.2 56.8c-4.2-1.2-6-4.8-5.4-9.4.6-4.2 4-8.8 8-12.4 4 4.2 6.6 8.8 6.4 13.2-.2 4.2-2.2 7.4-5.4 8.6l-.2 28.6 20.99-34.87a3.6 3.6 0 0 0 .25-3.18L64.05 25.38A2.2 2.2 0 0 0 62.01 24H37.99a2.2 2.2 0 0 0-2.04 1.38L27.16 47.35a3.6 3.6 0 0 0 .25 3.18Z"/></g></svg>`;
    case "youversion":
      return `<svg class="il-port-source-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M6.2 2.2H18A2.2 2.2 0 0 1 20.2 4.4V17.4A2.2 2.2 0 0 1 18 19.6H16.8V23L14.8 20.9L12.8 23V19.6H6.2A2.2 2.2 0 0 1 4 17.4V4.4A2.2 2.2 0 0 1 6.2 2.2ZM7.2 4.4H6.2V17.4H7.2V4.4ZM10.4 7H17V8.9H10.4V7ZM10.4 10.6H15.6V12.5H10.4V10.6Z"/></svg>`;
    case "logos":
      return `<svg class="il-port-source-logo" viewBox="-6 30 177 177" fill="none" aria-hidden="true"><polygon fill="currentColor" points="124.46,83.44 109.05,83.44 109.05,68.03 96.73,68.03 96.73,83.44 81.32,83.44 81.32,95.77 96.73,95.77 96.73,126.59 109.05,126.59 109.05,95.77 124.46,95.77"/><path fill="currentColor" d="M9.91 201.34c11.38-11.38 52.4-52.4 52.4-52.4s1.16-1.23 1.79-1.27c.69-.04 1.08.32 1.63.73 10.31 7.68 23.08 12.22 36.92 12.22 34.21 0 61.93-27.73 61.93-61.93 0-34.2-27.73-61.94-61.93-61.94-34.2 0-61.93 27.73-61.93 61.94 0 13.87 4.57 26.68 12.28 37 .39.53.56 1.05.52 1.7-.04.63-1.11 1.65-1.11 1.65S9.24 182.23.45 191.02c-2.47 2.47 6.61 13.17 9.46 10.32Zm92.76-54.7c-26.48 0-47.95-21.47-47.95-47.95 0-26.48 21.47-47.94 47.95-47.94 26.48 0 47.95 21.47 47.95 47.94 0 26.48-21.47 47.95-47.95 47.95Z"/></svg>`;
    case "obsidian":
      return `<svg class="il-port-source-logo" viewBox="0 0 256 256" fill="none" aria-hidden="true"><path fill="currentColor" d="M94.82 149.44c6.53-1.94 17.13-4.9 29.26-5.71a102.97 102.97 0 0 1-7.64-48.84c1.63-16.51 7.54-30.38 13.25-42.1l3.47-7.14 4.48-9.18c2.35-5 4.08-9.38 4.9-13.56.81-4.07.81-7.64-.2-11.11-1.03-3.47-3.07-7.14-7.15-11.21a17.02 17.02 0 0 0-15.8 3.77l-52.81 47.5a17.12 17.12 0 0 0-5.5 10.2l-4.5 30.18a149.26 149.26 0 0 1 38.24 57.2ZM54.45 106l-1.02 3.06-27.94 62.2a17.33 17.33 0 0 0 3.27 18.96l43.94 45.16a88.7 88.7 0 0 0 8.97-88.5A139.47 139.47 0 0 0 54.45 106Zm28.45 134.79 2.34.2c8.26.2 22.33 1.02 33.64 3.06 9.28 1.73 27.73 6.83 42.82 11.21 11.52 3.47 23.45-5.8 25.08-17.73 1.23-8.67 3.57-18.46 7.75-27.53a94.81 94.81 0 0 0-25.9-40.99 56.48 56.48 0 0 0-29.56-13.35 96.55 96.55 0 0 0-40.99 4.79 98.89 98.89 0 0 1-15.29 80.34h.1Zm118.97-43.03a574.87 574.87 0 0 0 19.78-31.6 8.67 8.67 0 0 0-.61-9.48 185.58 185.58 0 0 1-21.82-35.9c-5.91-14.16-6.73-36.08-6.83-46.69 0-4.07-1.22-8.05-3.77-11.21l-34.16-43.33c0 1.94-.4 3.87-.81 5.81a76.42 76.42 0 0 1-5.71 15.9l-4.7 9.8-3.36 6.72a111.95 111.95 0 0 0-12.03 38.23 93.9 93.9 0 0 0 8.67 47.92 67.9 67.9 0 0 1 39.56 16.52 99.4 99.4 0 0 1 25.8 37.31Z"/></svg>`;
    case "route-bible":
      return `<svg class="il-port-source-logo" viewBox="16 11.5 68 68" fill="none" aria-hidden="true"><path fill="currentColor" d="M32.5 32.5 45 45V35h10v10l12.5-12.5-14.672-14.672a4 4 0 0 0-5.656 0ZM67.5 32.5 55 45h10v10H55l12.5 12.5 14.672-14.672a4 4 0 0 0 0-5.656Zm0 35L55 55v3l2.111 14.247a2.5 2.5 0 0 0 4.241 1.401Zm-35 0 6.148 6.148a2.5 2.5 0 0 0 4.241-1.401L45 58v-3Zm0 0L45 55H35V45h10L32.5 32.5 17.828 47.172a4 4 0 0 0 0 5.656Z"/></svg>`;
    default:
      return "";
  }
}

export function renderChevronSvg(): string {
  return `<svg class="il-res-chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M1.5 1.25L5 4.75l3.5-3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function renderFoldDiagramSvg(stepIndex: number): string {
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

export function formatRichNoteText(raw: string): string {
  let html = escapeHtml(raw);
  html = html.replace(/\[\[([A-Z0-9._-]+)\]\]/g, (_m, refCode: string) => {
    const parsed = parseRef(refCode);
    const label = parsed ? humanRefLabel(parsed.canonical) : refCode;
    return `<span class="il-detail-inline-ref">${escapeHtml(label)}</span>`;
  });
  html = html.replace(/\(([GH]\d{1,5})\)/g, (_m, code: string) => `<span class="il-detail-strongs">${escapeHtml(code)}</span>`);
  return html;
}

export function renderResultSummaryHtml(item: QueryResultItem): string {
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

export function renderResultDetailHtml(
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

export function renderHighlightedQueryHtml(query: string): string {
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

export function renderHighlightedTokens(tokens: readonly HighlightToken[]): string {
  if (tokens.length === 0) return " ";
  return tokens
    .map((tok) => {
      const safe = escapeHtml(tok.text);
      if (tok.kind === "plain") return safe;
      return `<span class="il-tok-${tok.kind}">${safe}</span>`;
    })
    .join("");
}

export function renderHighlightedLine(line: string): string {
  if (!line.trim()) return " ";
  return renderHighlightedTokens(tokenizeScriptLine(line));
}

export function buildDecadeRailHtml(activeFoldIndex: number, autoVal: "true" | "false"): string {
  return DECADE_FOLDS.map(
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
}

export function buildTimelineStepsHtml(activeFoldIndex: number): string {
  return DECADE_FOLDS.map(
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
}

export function buildTimelineDetailHtml(fold: DecadeFold, highlightedSnippet: string): string {
  return `
        <div class="il-timeline-detail-top">
          <div class="il-timeline-detail-meta">
            <span>${fold.index} · ${fold.year}</span>
            <span>${escapeHtml(formatActorDisplay(fold.actor))}</span>
            <span>${escapeHtml(humanRefLabel(fold.ref))}</span>
          </div>
          <button type="button" class="il-link-btn" data-action="inspect-fold-top" title="Open in workbench">Inspect ${renderArrowUpIconSvg()}</button>
        </div>
        <p class="il-timeline-detail-text">${escapeHtml(fold.summary)}</p>
        ${highlightedSnippet ? `<code class="il-timeline-snippet">${highlightedSnippet}</code>` : ""}
      `;
}

export function buildVerseStageHtml(snippet: VerseSnippet, hlActive: boolean): string {
  let verseHtml = escapeHtml(snippet.text);
  if (snippet.highlightPhrase && hlActive) {
    const escapedPhrase = escapeHtml(snippet.highlightPhrase);
    const cls = snippet.highlightStyle === "blue" ? "il-hl il-hl-blue" : "il-hl il-hl-gold";
    verseHtml = verseHtml.replace(escapedPhrase, `<mark class="${cls}">${escapedPhrase}</mark>`);
  }
  return `
      <div class="il-verse-head">
        <span class="il-verse-title">
          <span>${escapeHtml(snippet.title)}</span>
          <span class="il-verse-tr">${escapeHtml(snippet.translation)}</span>
        </span>
      </div>
      <p class="il-verse-text">${verseHtml}</p>
    `;
}

export function buildGuestAccountBarHtml(): string {
  return `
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

export function buildAnatomyListHtml(activeId: string): string {
  return SYNTAX_ANATOMY.map(
    (item) => `
          <button
            type="button"
            class="il-anatomy-row"
            data-anatomy-id="${item.id}"
            aria-pressed="${item.id === activeId ? "true" : "false"}"
          >
            <span class="il-anatomy-token">${escapeHtml(item.token)}</span>
            <span class="il-anatomy-desc">${escapeHtml(item.plainEnglish)}</span>
          </button>
        `,
  ).join("");
}

export function buildQueryTabsHtml(activePresetId: string): string {
  return QUERY_PRESETS.map(
    (preset) => `
          <button
            type="button"
            class="il-qtab-btn"
            aria-pressed="${preset.id === activePresetId ? "true" : "false"}"
            data-select-recipe="${escapeHtml(preset.id)}"
          >${escapeHtml(preset.label)}</button>
        `,
  ).join("");
}

export function buildImportTabsHtml(activeSampleId: string, activeFilename: string): string {
  return IMPORT_SAMPLES.map(
    (sample) => {
      const pressed =
        sample.id === activeSampleId &&
        (activeFilename === sample.filename ||
          (sample.id === "capture" && activeFilename === "voice-note.txt") ||
          (sample.id === "youversion" && activeFilename === "youversion-account.json"));
      return `
          <button
            type="button"
            class="il-preset-btn"
            data-import-sample="${sample.id}"
            aria-pressed="${pressed ? "true" : "false"}"
          >${renderImportSourceLogoSvg(sample.id)}<span>${escapeHtml(sample.label)}</span></button>
        `;
    },
  ).join("");
}

export function formatEmbedHtmlSnippet(source: string): string {
  const indented = source
    .trimEnd()
    .split("\n")
    .map((ln) => (ln ? `    ${ln}` : ""))
    .join("\n");
  return `<interleaf-passage version="BSB" editable>\n  <pre>\n${indented}\n  </pre>\n</interleaf-passage>`;
}

function renderTokensExact(tokens: readonly HighlightToken[]): string {
  return tokens
    .map((tok) => {
      const safe = escapeHtml(tok.text);
      if (tok.kind === "plain") return safe;
      return `<span class="il-tok-${tok.kind}">${safe}</span>`;
    })
    .join("");
}

export function renderHighlightedEmbedHtmlSnippet(source: string): string {
  const trimmed = source.trimEnd();
  const rawLines = trimmed.split("\n");
  const tokenizedLines = tokenizeScript(trimmed);
  const leafLines = rawLines.map((raw, i) => {
    if (!raw) return "";
    const toks = tokenizedLines[i];
    return `    ${toks && toks.length > 0 ? renderTokensExact(toks) : escapeHtml(raw)}`;
  });
  const op = (s: string) => `<span class="il-tok-op">${escapeHtml(s)}</span>`;
  const tag = (s: string) => `<span class="il-tok-html-tag">${escapeHtml(s)}</span>`;
  const attr = (s: string) => `<span class="il-tok-html-attr">${escapeHtml(s)}</span>`;
  const str = (s: string) => `<span class="il-tok-string">${escapeHtml(s)}</span>`;
  return [
    `${op("<")}${tag("interleaf-passage")} ${attr("version")}${op("=")}${str('"BSB"')} ${attr("editable")}${op(">")}`,
    `  ${op("<")}${tag("pre")}${op(">")}`,
    ...leafLines,
    `  ${op("</")}${tag("pre")}${op(">")}`,
    `${op("</")}${tag("interleaf-passage")}${op(">")}`,
  ].join("\n");
}

export function buildLibraryTabsHtml(activeCategory: "all" | LibraryCategory = "all"): string {
  return LIBRARY_CATEGORIES.map(
    (cat) => `
        <button
          type="button"
          class="il-preset-btn"
          data-lib-cat="${cat.id}"
          aria-pressed="${activeCategory === cat.id ? "true" : "false"}"
        >${escapeHtml(cat.label)}</button>
      `,
  ).join("");
}

export function buildLibraryListHtml(
  catalog: LibraryCatalog,
  activeCategory: "all" | LibraryCategory = "all",
  selectedBooks?: ReadonlyMap<string, string>,
  busyPackId: string | null = null,
): string {
  const packs = catalog.packs.filter(
    (p) => activeCategory === "all" || p.category === activeCategory,
  );
  if (packs.length === 0) {
    return `<div class="il-lib-empty">No packs in this category yet.</div>`;
  }
  return packs
    .map((pack) => {
      const chosenBook =
        pack.kind === "sharded"
          ? (selectedBooks?.get(pack.id) ?? pickDefaultBookForPack(pack, "ROM"))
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
          : "";
      const isBusy = busyPackId === pack.id;
      const counts = formatLibraryCounts(sel.notes, sel.xrefs, sel.chains);
      const wireLbl = formatLibraryBytes(sel.brBytes);
      const rawLbl = formatLibraryBytes(sel.rawBytes);
      const downloadHref = resolveLibraryUrl(sel.path, true);
      const openHref = buildLibraryReaderHref(pack.id, sel.isFull ? null : chosenBook);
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
                  class="il-link-btn il-ico-btn"
                  data-lib-preview="${escapeHtml(pack.id)}"
                  aria-label="Preview ${escapeHtml(sel.label)} .leaf source"
                  title="${isBusy ? "Loading preview…" : `Preview ${escapeHtml(sel.label)} .leaf source`}"
                  ${isBusy ? 'disabled aria-busy="true"' : ""}
                >${renderCodeIconSvg()}</button>
                <a
                  class="il-link-btn il-ico-btn"
                  href="${escapeHtml(downloadHref)}"
                  download="${escapeHtml(sel.filename)}"
                  aria-label="Download ${escapeHtml(sel.filename)}"
                  title="Download ${escapeHtml(sel.filename)} (${escapeHtml(wireLbl)} br → ${escapeHtml(rawLbl)} plain .leaf)"
                >${renderDownloadIconSvg()}</a>
                <a
                  class="il-link-btn il-ico-btn il-lib-open-btn"
                  href="${escapeHtml(openHref)}"
                  data-lib-open="${escapeHtml(pack.id)}"
                  aria-label="Open ${escapeHtml(sel.label)} in Reader"
                  title="Open ${escapeHtml(sel.label)} in Reader"
                >${renderArrowUpRightIconSvg()}</a>
              </div>
            </div>
          </div>
        `;
    })
    .join("");
}

export function buildLibraryFootHtml(catalog: LibraryCatalog): string {
  const t = catalog.totals;
  const savedPct = Math.round((1 - t.brBytes / Math.max(1, t.rawBytes)) * 100);
  return `
      <span>${t.packs} open packs · ${t.files} canonical .leaf files · ${formatLibraryBytes(t.rawBytes)} plain → ${formatLibraryBytes(t.brBytes)} Brotli-11 (-${savedPct}%)</span>
      <span class="il-lib-mirrors">
        <a href="https://github.com/dpshde/interleaf-library" rel="noreferrer">GitHub</a>
        <span aria-hidden="true">·</span>
        <a href="https://huggingface.co/datasets/dpshade22/open-bible-commentaries" rel="noreferrer">Hugging Face Parquet</a>
        <span aria-hidden="true">·</span>
        <a href="/library/catalog.json">catalog.json</a>
      </span>
    `;
}

export interface LandingSsrSlots {
  readonly decadeRailHtml?: string;
  readonly scriptCodeHtml?: string;
  readonly qbTargetOptionsHtml?: string;
  readonly qbScopeOptionsHtml?: string;
  readonly qbAuthorOptionsHtml?: string;
  readonly qbTagOptionsHtml?: string;
  readonly qbTargetActive?: string;
  readonly qbScopeActive?: string;
  readonly qbAuthorActive?: string;
  readonly qbTagActive?: string;
  readonly qlInputValue?: string;
  readonly queryCountText?: string;
  readonly verseStageHtml?: string;
  readonly resultsListHtml?: string;
  readonly accountBarHtml?: string;
  readonly timelineStepsHtml?: string;
  readonly timelineDetailHtml?: string;
  readonly anatomyListHtml?: string;
  readonly anatomyDetailHtml?: string;
  readonly queryRecipesHtml?: string;
  readonly importTabsHtml?: string;
  readonly importFilename?: string;
  readonly importInputText?: string;
  readonly exportFilename?: string;
  readonly portOutputHtml?: string;
  readonly portStatsHtml?: string;
  readonly libraryTabsHtml?: string;
  readonly libraryListHtml?: string;
  readonly libraryFootHtml?: string;
  readonly embedSnippetHtml?: string;
  readonly embedSnippetText?: string;
  readonly embedDeclarativeShadowHtml?: string;
  readonly embedInitialLeaf?: string;
  readonly provSpecimenHtml?: string;
}

export function renderLandingShellHtml(slots: LandingSsrSlots = {}): string {
  return `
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
              <a class="il-btn-primary" href="/">Open Web Reader</a>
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
            <a class="il-nav-link" href="#library">Library</a>
            <a class="il-nav-link" href="#embed">Embed</a>
            <a class="il-nav-link" href="/docs">Docs</a>
          </nav>
          <a class="il-btn-reader" href="/">Open Reader</a>
        </header>

        <div class="il-right-stage">
          <nav class="il-decade-rail" aria-label="Sixty-year study timeline" data-decade-rail>${slots.decadeRailHtml ?? ""}</nav>

          <div class="il-workbench" id="workbench">
          <div class="il-script-pane" aria-label="Live synchronized .leaf plain-text file">
            <div class="il-script-meta">
              <div class="il-file-meta-group" data-file-meta>
                <strong>dylan-bible.leaf</strong>
                <span>Illustrative 60-yr file</span>
              </div>
              <div class="il-script-tools">
                <button type="button" class="il-script-btn il-ico-btn" data-action="copy-leaf" aria-label="Copy .leaf" title="Copy .leaf">${renderCopyIconSvg()}</button>
                <button type="button" class="il-script-btn il-ico-btn" data-action="download-leaf" aria-label="Download .leaf" title="Download .leaf">${renderDownloadIconSvg()}</button>
              </div>
            </div>
            <div class="il-script-code" role="region" aria-label="Live .leaf source code" tabindex="0" data-script-code>${slots.scriptCodeHtml ?? ""}</div>
          </div>

          <div class="il-ui-pane" aria-label="Interactive study and query workbench">
            <div class="il-qbuilder" aria-label="Visual query builder">
              <div class="il-qblocks-row">
                <div class="il-qblocks">
                  <select class="il-qselect" aria-label="What to show" data-qb-target data-active="${slots.qbTargetActive ?? "true"}">${slots.qbTargetOptionsHtml ?? ""}</select>
                  <select class="il-qselect" aria-label="Passage scope" data-qb-scope data-active="${slots.qbScopeActive ?? "true"}">${slots.qbScopeOptionsHtml ?? ""}</select>
                  <select class="il-qselect" aria-label="Author filter" data-qb-author data-active="${slots.qbAuthorActive ?? "false"}">${slots.qbAuthorOptionsHtml ?? ""}</select>
                  <select class="il-qselect" aria-label="Tag filter" data-qb-tag data-active="${slots.qbTagActive ?? "false"}">${slots.qbTagOptionsHtml ?? ""}</select>
                </div>
                <div class="il-qmeta">
                  <span class="il-query-count" data-query-count>${escapeHtml(slots.queryCountText ?? "")}</span>
                  <button type="button" class="il-ql-toggle" data-action="toggle-ql-editor" aria-expanded="false" data-active="false">QL</button>
                </div>
              </div>
              <div class="il-ql-editor" data-ql-editor hidden>
                <input
                  type="text"
                  class="il-ql-input"
                  aria-label="Edit raw Interleaf query language expression"
                  spellcheck="false"
                  autocomplete="off"
                  value="${escapeHtml(slots.qlInputValue ?? "")}"
                  data-ql-input
                />
                <button type="button" class="il-ql-toggle il-ico-btn" data-action="reset-ql-editor" aria-label="Reset query" title="Reset query">${renderResetIconSvg()}</button>
              </div>
            </div>

            <div class="il-verse-stage" data-verse-stage>${slots.verseStageHtml ?? ""}</div>

            <div class="il-results-list" role="list" aria-label="Matching study artifacts" data-results-list>${slots.resultsListHtml ?? ""}</div>

            <div class="il-account-dock">
              <div class="il-inline-panel" data-create-guide hidden>
                <div class="il-inline-panel-head">
                  <span>Start your personal .leaf Bible with route.bible</span>
                  <button type="button" class="il-link-btn il-ico-btn" data-action="close-create-guide" aria-label="Close" title="Close">${renderCloseIconSvg()}</button>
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
                  <span data-composer-title>Add a margin note (saves live to .leaf)</span>
                  <button type="button" class="il-link-btn il-ico-btn" data-action="close-composer" aria-label="Cancel" title="Cancel">${renderCloseIconSvg()}</button>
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

        <div class="il-right-footer il-account-bar" data-account-bar>${slots.accountBarHtml ?? ""}</div>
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
              <div class="il-timeline-steps" role="group" aria-label="Generational timeline" data-timeline-steps>${slots.timelineStepsHtml ?? ""}</div>
              <div class="il-timeline-detail" data-timeline-detail>${slots.timelineDetailHtml ?? ""}</div>
            </div>
          </div>
        </div>
      </section>

      <section class="il-provenance-band il-snap-section il-surface-vermilion" id="provenance" aria-label="Strict human and AI provenance">
        <div class="il-prov-grid">
          <div>
            <h2 class="il-prov-title">Your children always know which notes were yours.</h2>
            <p class="il-prov-copy">
              Every line declares its author. AI drafts stay <code>proposed</code> until you stamp <code>verified</code>—preserving attribution.
            </p>
          </div>

          <div class="il-prov-specimen" data-prov-specimen>${slots.provSpecimenHtml ?? ""}</div>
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
            <div class="il-anatomy-list" role="group" aria-label="Syntax constructs" data-anatomy-list>${slots.anatomyListHtml ?? ""}</div>
            <div class="il-anatomy-detail" data-anatomy-detail>${slots.anatomyDetailHtml ?? ""}</div>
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

            <div class="il-query-panel" data-query-recipes>${slots.queryRecipesHtml ?? ""}</div>
          </div>
        </div>
      </section>

      <section class="il-section il-snap-section il-surface-washi" id="portability">
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Convert any type of notes into .leaf.</h2>
            <p class="il-sub">
              Voice, rough notes, tablet pages, or exports from YouVersion and Logos—converted locally in WASM, leave anytime.
            </p>
          </div>

          <div class="il-port-bar">
            <div class="il-port-tabs il-port-tabs--sources" role="group" aria-label="Sample import sources" data-import-tabs>${slots.importTabsHtml ?? ""}</div>
            <div class="il-port-tabs il-port-tabs--outputs" role="group" aria-label="Output format" data-export-tabs>
              <button type="button" class="il-preset-btn" data-export-mode="leaf" aria-pressed="true">.leaf</button>
              <button type="button" class="il-preset-btn" data-export-mode="markdown" aria-pressed="false">Markdown</button>
            </div>
          </div>

          <div class="il-yv-review" data-yv-review hidden></div>

          <div class="il-port-grid">
            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-import-filename>${escapeHtml(slots.importFilename ?? "")}</span>
                <div class="il-port-head-actions">
                  <button
                    type="button"
                    class="il-mini-action"
                    data-action="capture-mic"
                    data-capture-mic-btn
                    title="Dictate study notes straight into .leaf in your browser"
                  >${renderCaptureMicIconSvg()}<span data-capture-mic-label>Mic</span></button>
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
                    accept=".txt,.md,.markdown,.note,.mark,.rmdoc,.png,.jpg,.jpeg,.webp,.json,.csv,.tsv,.html,.htm,.jsonl,.leaf"
                    hidden
                    data-import-file-input
                  />
                  <button type="button" class="il-mini-action il-ico-btn" data-action="upload-import-file" aria-label="Upload file" title="Upload file">${renderUploadIconSvg()}</button>
                </div>
              </div>
              <textarea
                class="il-port-textarea"
                aria-label="Source highlights or notes to convert into .leaf"
                spellcheck="false"
                data-import-input
              >${escapeHtml(slots.importInputText ?? "")}</textarea>
              <div class="il-port-stats">
                <span data-import-hint>Local in WASM · voice, text, or <a class="il-port-capture-link" href="https://capture.interleaf.bible">Supernote &amp; scans</a></span>
                <button type="button" class="il-link-btn il-ico-btn" data-action="reset-import-sample" aria-label="Reset sample" title="Reset sample">${renderResetIconSvg()}</button>
              </div>
            </div>

            <div class="il-port-col">
              <div class="il-port-col-head">
                <span class="il-port-filename" data-export-filename>${escapeHtml(slots.exportFilename ?? "converted-study.leaf")}</span>
                <div class="il-port-head-actions">
                  <button type="button" class="il-link-btn il-ico-btn" data-action="copy-converted" aria-label="Copy converted output" title="Copy">${renderCopyIconSvg()}</button>
                  <button type="button" class="il-mini-action il-ico-btn" data-action="download-converted" aria-label="Download converted file" title="Download">${renderDownloadIconSvg()}</button>
                </div>
              </div>
              <pre class="il-port-output" data-port-output>${slots.portOutputHtml ?? ""}</pre>
              <div class="il-port-stats" data-port-stats>${slots.portStatsHtml ?? ""}</div>
            </div>
          </div>
          <div class="il-inline-notice il-port-notice" data-port-notice hidden></div>
        </div>
      </section>

      <section class="il-section il-snap-section il-surface-paper" id="library" data-library-shelf>
        <div class="il-wrap">
          <div class="il-lib-head">
            <div>
              <h2 class="il-h2">Open .leaf library</h2>
              <p class="il-sub">
                Open-licensed commentaries, Church Fathers, historic creeds, and 341k TSK cross-references in clean <code>.leaf</code> format—open beside any chapter, download, or mount in your own app.
              </p>
            </div>
            <div class="il-lib-tabs" role="group" aria-label="Library categories" data-library-tabs>${slots.libraryTabsHtml ?? buildLibraryTabsHtml("all")}</div>
          </div>
          <div class="il-lib-frame">
            <div class="il-lib-list" data-library-list>${slots.libraryListHtml ?? `<div class="il-lib-empty">Loading open .leaf library…</div>`}</div>
            <div class="il-lib-foot" data-library-foot>${slots.libraryFootHtml ?? `<span>Open .leaf datasets · verified 0-error canonical .leaf</span>`}</div>
          </div>
        </div>
      </section>
    </main>

    <div class="il-close-snap">
      <section class="il-section il-embed-section il-surface-washi" id="embed" data-embed-section>
        <div class="il-wrap">
          <div class="il-section-head">
            <h2 class="il-h2">Embed a .leaf passage anywhere.</h2>
            <p class="il-sub">
              Drop plain .leaf syntax into any web page with <code>interleaf-embed</code> and <code>@faith-tools/bible-sdk</code>.
            </p>
          </div>

          <div class="il-embed-split">
            <div class="il-embed-source">
              <button type="button" class="il-script-btn il-ico-btn il-embed-copy" data-action="copy-embed-snippet" aria-label="Copy embed HTML" title="Copy HTML">${renderCopyIconSvg()}</button>
              <pre class="il-embed-code" data-embed-snippet>${slots.embedSnippetHtml ?? escapeHtml(slots.embedSnippetText ?? "")}</pre>
              <div class="il-embed-foot">
                <code>npm i interleaf-embed interleaf @faith-tools/bible-sdk</code>
                <a class="il-embed-doc-link" href="/docs/automate/embed">Docs</a>
              </div>
            </div>

            <div class="il-embed-live">
              <interleaf-passage version="BSB" theme="light" editable data-embed-widget>${slots.embedDeclarativeShadowHtml ?? ""}<pre>${escapeHtml(slots.embedInitialLeaf ?? "")}</pre></interleaf-passage>
            </div>
          </div>
        </div>
      </section>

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
              <a href="https://capture.interleaf.bible">Capture</a>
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
}
