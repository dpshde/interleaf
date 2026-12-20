import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import { extractBsbChapterTargets, loadBsbVersesForTargets } from "../core/bsb-grounding.js";
import { compileAndVerifyCapture } from "../core/compiler.js";
import { getBrowserInterleaf } from "../core/interleaf-bridge.js";
import { applyOfflineSearchToPlan, getBrowserOfflineSearch } from "../core/offline-search.js";
import { parseRemarkableRmdoc, parseRemarkableText } from "../core/remarkable.js";
import { parseSupernoteBinary, type SupernotePageBitmap } from "../core/supernote.js";
import type {
  BsbVerse,
  CapturePrecision,
  CompiledCaptureResult,
  ProvenanceMode,
  SourceModality,
  SpanRouteDecision,
  VerbatimSpan,
  ZeroProseSpanPlan,
} from "../core/types.js";
import {
  buildDeterministicFallbackPlan,
  createVerbatimSpans,
  splitRawSegmentsWithParagraphs,
} from "../core/verbatim.js";
import { interleafReaderUrl, renderHighlightedLeaf } from "./leaf-highlight.js";
import { LiveSpeechTranscriber, VoiceRecorder } from "./voice-recorder.js";

const SAMPLE_NOTES = `Oct 19, 2026 - Morning study
Romans 8:1
Forensic acquittal: no condemnation in Christ Jesus
cf. John 3:18

The older brother's resentment shows you can be lost inside the Father's house too.
God is faithful even when life feels heavy.
Buy coffee filters after church`;

interface AppState {
  engine: InterleafEngine | null;
  signedIn: boolean;
  actor: string;
  aiAvailable: boolean;
  vaultAvailable: boolean;
  precision: CapturePrecision;
  provenance: ProvenanceMode;
  usedAi: boolean;
  bsbGrounded: boolean;
  searchGrounded: boolean;
  bsbVerses: BsbVerse[];
  spans: VerbatimSpan[];
  plan: Record<string, SpanRouteDecision>;
  compiled: CompiledCaptureResult | null;
  sourceKind: SourceModality;
  title: string;
  tag: string;
}

const state: AppState = {
  engine: null,
  signedIn: false,
  actor: "human:reader",
  aiAvailable: false,
  vaultAvailable: false,
  precision: "verse",
  provenance: "pending",
  usedAi: false,
  bsbGrounded: false,
  searchGrounded: false,
  bsbVerses: [],
  spans: [],
  plan: {},
  compiled: null,
  sourceKind: "text",
  title: "Study Capture",
  tag: "#capture",
};

const liveSpeech = new LiveSpeechTranscriber();
const recorder = new VoiceRecorder();
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function setNotice(msg: string | null) {
  const box = el<HTMLDivElement>("status-line");
  box.hidden = !msg;
  box.textContent = msg ?? "";
}

function setError(msg: string | null) {
  const banner = el<HTMLDivElement>("error-banner");
  banner.hidden = !msg;
  banner.textContent = msg ?? "";
}

function formatTimer(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function sliceBitmapCropDataUrl(
  bitmap: SupernotePageBitmap | undefined,
  bbox?: readonly [number, number, number, number],
): string | undefined {
  if (!bitmap || !bbox) return undefined;
  const pad = 10;
  const x0 = Math.max(0, Math.floor(bbox[0] - pad));
  const y0 = Math.max(0, Math.floor(bbox[1] - pad));
  const x1 = Math.min(bitmap.width, Math.ceil(bbox[2] + pad));
  const y1 = Math.min(bitmap.height, Math.ceil(bbox[3] + pad));
  const cw = x1 - x0;
  const ch = y1 - y0;
  if (cw <= 4 || ch <= 4) return undefined;

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = bitmap.width;
  fullCanvas.height = bitmap.height;
  const fctx = fullCanvas.getContext("2d");
  if (!fctx) return undefined;
  fctx.putImageData(
    new ImageData(new Uint8ClampedArray(bitmap.rgba), bitmap.width, bitmap.height),
    0,
    0,
  );

  const cropCanvas = document.createElement("canvas");
  cropCanvas.width = cw;
  cropCanvas.height = ch;
  const cctx = cropCanvas.getContext("2d");
  if (!cctx) return undefined;
  cctx.fillStyle = "#fdfcf9";
  cctx.fillRect(0, 0, cw, ch);
  cctx.drawImage(fullCanvas, x0, y0, cw, ch, 0, 0, cw, ch);
  return cropCanvas.toDataURL("image/png");
}

async function recompileAndRender(): Promise<void> {
  if (!state.engine || state.spans.length === 0) return;
  const chapterHint = el<HTMLInputElement>("chapter-hint").value.trim() || null;
  const compiled = await compileAndVerifyCapture(state.spans, state.plan, state.engine, {
    mode: state.provenance,
    precision: state.precision,
    chapterHint,
    humanActor: state.actor,
    aiActor: state.usedAi ? "ai:cf-gemma-4-26b" : "tool:capture",
    tag: state.tag,
    title: state.title,
    bsbVerses: state.bsbVerses,
  });
  state.compiled = compiled;
  renderResult(compiled);
}

function makeSvgIcon(pathMarkup: string, size = 14): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = pathMarkup;
  return svg;
}

const CHECK_ICON_PATH = '<polyline points="20 6 9 17 4 12" />';
const SPARKLE_ICON_PATH =
  '<path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3z" />';
const LOGOUT_ICON_PATH =
  '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />';

function flashIconOk(btn: HTMLButtonElement): void {
  const original = btn.innerHTML;
  btn.dataset.ok = "true";
  btn.replaceChildren(makeSvgIcon(CHECK_ICON_PATH, 14));
  setTimeout(() => {
    delete btn.dataset.ok;
    btn.innerHTML = original;
  }, 1200);
}

function renderResult(compiled: CompiledCaptureResult): void {
  el("result-section").hidden = false;

  const kept = compiled.proof.keptNoteSpans + compiled.proof.keptXrefSpans;
  const usedOffline = !state.usedAi || compiled.fallbackUsed;
  const modeTag = usedOffline ? "offline" : "AI";
  const summaryEl = el("proof-summary");
  summaryEl.replaceChildren();
  if (compiled.proof.passed) {
    summaryEl.appendChild(makeSvgIcon(CHECK_ICON_PATH, 13));
    summaryEl.appendChild(document.createTextNode(`${kept} · ${modeTag}`));
  } else {
    summaryEl.textContent = `${compiled.proof.diagnostics.length} diagnostic(s)`;
  }
  el("proof-detail").textContent =
    `SHA-256 byte identity: ${compiled.proof.byteIdentityVerified ? "pass" : "fail"} · ` +
    `leaf check: ${compiled.proof.leafCheckPassed ? "0 errors" : compiled.proof.diagnostics.join("; ")} · ` +
    `spans: ${kept} kept, ${compiled.proof.filteredSpans} skipped, ${compiled.proof.headerSpans} headings` +
    (usedOffline
      ? state.searchGrounded
        ? " · offline WASM + 31k-verse v6-Det"
        : " · offline WASM router"
      : " · AI router") +
    (state.bsbGrounded ? " · BSB-grounded" : "");
  el("result-signin-link").hidden = !(usedOffline && !state.signedIn && state.vaultAvailable);
  const refineBtn = el<HTMLButtonElement>("refine-ai-btn");
  refineBtn.hidden = !(usedOffline && state.signedIn && state.aiAvailable && state.spans.length > 0);

  const blocksEl = el<HTMLDivElement>("blocks-container");
  blocksEl.innerHTML = "";

  for (const blk of compiled.blocks) {
    const card = document.createElement("article");
    card.className = "ic-card";

    const head = document.createElement("div");
    head.className = "ic-card-head";
    const refLink = document.createElement("a");
    refLink.className = "ic-ref-link";
    refLink.href = interleafReaderUrl(blk.ref);
    refLink.target = "_blank";
    refLink.rel = "noopener";
    refLink.title = `Open ${blk.label} in Interleaf Reader`;
    const refSpan = document.createElement("span");
    refSpan.className = "ic-ref";
    refSpan.textContent = `@${blk.ref}`;
    const lblSpan = document.createElement("span");
    lblSpan.className = "ic-ref-label";
    lblSpan.textContent = blk.label;
    refLink.appendChild(refSpan);
    refLink.appendChild(lblSpan);
    head.appendChild(refLink);

    if (blk.inferredAnchor) {
      const badge = document.createElement("span");
      badge.className = "ic-inferred-ico";
      badge.title = "Inferred reference";
      badge.setAttribute("aria-label", "Inferred reference");
      badge.appendChild(makeSvgIcon(SPARKLE_ICON_PATH, 13));
      head.appendChild(badge);
    }
    card.appendChild(head);

    for (const xr of blk.xrefs) {
      const xrRow = document.createElement("div");
      xrRow.className = "ic-xref";
      xrRow.appendChild(document.createTextNode("xref -> "));
      const xrLink = document.createElement("a");
      xrLink.className = "ic-xref-link";
      xrLink.href = interleafReaderUrl(xr.toRef);
      xrLink.target = "_blank";
      xrLink.rel = "noopener";
      xrLink.title = `Open ${xr.toRef} in Interleaf Reader`;
      xrLink.textContent = xr.toRef;
      xrRow.appendChild(xrLink);
      if (xr.rel !== "see") {
        xrRow.appendChild(document.createTextNode(` (${xr.rel})`));
      }
      card.appendChild(xrRow);
    }

    for (const sp of blk.noteSpans) {
      if (sp.cropDataUrl) {
        const img = document.createElement("img");
        img.className = "ic-ink-crop";
        img.src = sp.cropDataUrl;
        img.alt = "Original handwriting crop";
        card.appendChild(img);
      }
      const txt = document.createElement("div");
      txt.className = "ic-line";
      txt.textContent = sp.rawText;
      card.appendChild(txt);
    }

    blocksEl.appendChild(card);
  }

  const drawer = el<HTMLDetailsElement>("filtered-drawer");
  const list = el<HTMLDivElement>("filtered-list");
  if (compiled.filtered.length > 0) {
    drawer.hidden = false;
    drawer.open = compiled.blocks.length === 0;
    el("filtered-summary").textContent = `${compiled.filtered.length} skipped`;
    list.innerHTML = "";
    for (const item of compiled.filtered) {
      const row = document.createElement("div");
      row.className = "ic-skipped-row";

      const txt = document.createElement("div");
      if (item.span.cropDataUrl) {
        const img = document.createElement("img");
        img.className = "ic-ink-crop";
        img.src = item.span.cropDataUrl;
        img.alt = "Skipped ink crop";
        txt.appendChild(img);
      }
      const line = document.createElement("span");
      line.textContent = item.span.rawText;
      txt.appendChild(line);

      const rescue = document.createElement("div");
      rescue.className = "ic-rescue";
      const refInput = document.createElement("input");
      refInput.placeholder = "ROM.8.1";
      refInput.setAttribute("aria-label", "Assign reference");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ic-icon-btn";
      btn.title = "Keep note";
      btn.setAttribute("aria-label", "Keep note");
      btn.appendChild(makeSvgIcon(CHECK_ICON_PATH, 14));
      btn.addEventListener("click", async () => {
        if (!state.engine) return;
        const parsed = state.engine.parseRef(refInput.value.trim());
        if (!parsed) {
          setError(`Unknown ref: "${refInput.value.trim()}"`);
          return;
        }
        setError(null);
        state.plan[`s${item.span.id}`] = {
          kind: "note",
          ref: parsed.canonical,
          to_ref: "",
          rel: "see",
          confidence: "high",
          filter_reason: "none",
        };
        await recompileAndRender();
      });
      rescue.appendChild(refInput);
      rescue.appendChild(btn);

      row.appendChild(txt);
      row.appendChild(rescue);
      list.appendChild(row);
    }
  } else {
    drawer.hidden = true;
  }

  renderHighlightedLeaf(el("leaf-code"), compiled.leafDocument, state.engine);
  const sumiTag = document.querySelector<HTMLSpanElement>(".ic-sumi-tag");
  if (sumiTag) {
    sumiTag.textContent = state.provenance === "pending" ? ".leaf · proposed" : ".leaf";
  }
  el("push-vault-btn").hidden = !(
    state.signedIn &&
    state.vaultAvailable &&
    compiled.leafFragment.length > 0
  );
}

function needsFullBibleSearch(spans: readonly VerbatimSpan[], plan: ZeroProseSpanPlan): boolean {
  for (const sp of spans) {
    const d = plan[`s${sp.id}`];
    if (!d) continue;
    if (d.kind === "filter" && d.filter_reason === "ambiguous_no_clear_ref") return true;
    if (d.kind === "note") {
      if (/^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}(?:-\d{1,3})?$/.test(d.ref)) return true;
      if (!d.to_ref && /\b(?:reminds?\s+me\s+of|just\s+like|similar\s+to|echoes?|parallels?|alludes?\s+to|contrasts?\s+with)\b/i.test(sp.rawText)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Default free, zero-server-cost placement:
 * 1. Explicit refs + chapter-scoped BSB lexical grounding in WASM.
 * 2. Offline 31k-verse `v6-Det` search (cached once in browser) for zero-ref allusions,
 *    chapter-to-verse refinement, and unreferenced inline xrefs.
 */
async function routeOffline(
  spans: VerbatimSpan[],
  options: { sourceKind: SourceModality; title: string; tag: string },
): Promise<void> {
  if (!state.engine) return;
  setError(null);
  state.spans = spans;
  state.sourceKind = options.sourceKind;
  state.title = options.title;
  state.tag = options.tag;

  const chapterHint = el<HTMLInputElement>("chapter-hint").value.trim() || null;
  const convertBtn = el<HTMLButtonElement>("convert-btn");
  convertBtn.disabled = true;
  convertBtn.textContent = "Matching…";
  try {
    const targets = extractBsbChapterTargets(spans, state.engine, chapterHint);
    const bsbVerses = await loadBsbVersesForTargets(targets);
    state.bsbVerses = bsbVerses;
    state.bsbGrounded = bsbVerses.length > 0;
    state.usedAi = false;
    state.searchGrounded = false;

    let plan: Record<string, SpanRouteDecision> = {
      ...buildDeterministicFallbackPlan(spans, state.engine, chapterHint, bsbVerses),
    };

    if (needsFullBibleSearch(spans, plan)) {
      const searchEngine = await getBrowserOfflineSearch();
      if (searchEngine) {
        const upgraded = applyOfflineSearchToPlan(spans, plan, state.engine, searchEngine);
        plan = upgraded.plan;
        state.searchGrounded = true;
      }
    }

    state.plan = plan;
    await recompileAndRender();
  } finally {
    convertBtn.disabled = false;
    convertBtn.textContent = "Convert";
  }
}

/**
 * Optional signed-in AI refinement for abstract sermon takeaways, run-on multi-verse splitting,
 * and handwritten ink notes.
 */
async function refineWithAi(): Promise<void> {
  if (!state.engine || state.spans.length === 0) return;
  if (!state.signedIn || !state.aiAvailable) return;
  setError(null);

  const chapterHint = el<HTMLInputElement>("chapter-hint").value.trim() || null;
  const refineBtn = el<HTMLButtonElement>("refine-ai-btn");
  const refineLbl = el<HTMLSpanElement>("refine-ai-label");
  const convertBtn = el<HTMLButtonElement>("convert-btn");
  refineBtn.disabled = true;
  refineLbl.textContent = "…";
  convertBtn.disabled = true;

  try {
    const res = await fetch("/api/capture/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        lines: state.spans.map((s) => s.rawText),
        pages: state.spans.map((s) => s.page ?? null),
        paragraphs: state.spans.map((s) => s.paragraph ?? null),
        sourceKind: state.sourceKind,
        chapterHint,
        precision: state.precision,
        title: state.title,
        tag: state.tag,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      aiError?: string;
      fallbackUsed?: boolean;
      bsbGrounded?: boolean;
      plan?: ZeroProseSpanPlan | null;
    } | null;

    if (!res.ok || !data?.ok || !data.plan || data.fallbackUsed) {
      setNotice(data?.error ?? data?.aiError ?? "Kept offline placement (AI unavailable).");
      return;
    }
    state.usedAi = true;
    state.bsbGrounded = Boolean(data.bsbGrounded);
    state.bsbVerses = [];
    state.plan = { ...data.plan };
    await recompileAndRender();
  } finally {
    refineBtn.disabled = false;
    refineLbl.textContent = "AI";
    convertBtn.disabled = false;
  }
}

function bitmapHasInk(bitmap: SupernotePageBitmap): boolean {
  let ink = 0;
  for (let i = 3; i < bitmap.rgba.length; i += 4) {
    if (bitmap.rgba[i] > 16) {
      ink++;
      if (ink >= 64) return true;
    }
  }
  return false;
}

function bitmapToPaperDataUrl(bitmap: SupernotePageBitmap, maxWidth = 1404): string {
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = bitmap.width;
  srcCanvas.height = bitmap.height;
  const sctx = srcCanvas.getContext("2d");
  if (!sctx) throw new Error("Canvas 2D unavailable.");
  sctx.putImageData(
    new ImageData(new Uint8ClampedArray(bitmap.rgba), bitmap.width, bitmap.height),
    0,
    0,
  );

  const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
  const outW = Math.round(bitmap.width * scale);
  const outH = Math.round(bitmap.height * scale);
  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext("2d");
  if (!octx) throw new Error("Canvas 2D unavailable.");
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, outW, outH);
  octx.drawImage(srcCanvas, 0, 0, outW, outH);
  return outCanvas.toDataURL("image/png");
}

async function imageFileToDataUrl(file: File, maxDim = 1600): Promise<string> {
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Could not decode image file."));
      i.src = objUrl;
    });
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    const scale = longest > maxDim ? maxDim / longest : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return file.type === "image/png" ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.88);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

function renderSourcePages(
  pages: ReadonlyArray<{ page: number; dataUrl: string }>,
  openByDefault = false,
): void {
  const drawer = el<HTMLDetailsElement>("source-pages-drawer");
  const grid = el<HTMLDivElement>("source-pages-grid");
  if (pages.length === 0) {
    drawer.hidden = true;
    grid.replaceChildren();
    return;
  }
  drawer.hidden = false;
  drawer.open = openByDefault;
  el("source-pages-summary").textContent = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
  const frag = document.createDocumentFragment();
  for (const p of pages) {
    const fig = document.createElement("figure");
    fig.className = "ic-page-card";
    const img = document.createElement("img");
    img.src = p.dataUrl;
    img.alt = `Handwritten page ${p.page}`;
    const cap = document.createElement("figcaption");
    cap.textContent = `Page ${p.page}`;
    fig.appendChild(img);
    fig.appendChild(cap);
    frag.appendChild(fig);
  }
  grid.replaceChildren(frag);
}

async function transcribeInkPages(
  pages: ReadonlyArray<{ page: number; dataUrl: string }>,
  meta: { fileName: string; title: string; sourceKind: SourceModality; tag: string },
): Promise<void> {
  if (!state.engine) return;
  if (pages.length === 0) {
    setNotice(`${meta.fileName}: no ink strokes detected.`);
    return;
  }
  const cappedPages = pages.slice(0, 8);
  const truncatedNote = pages.length > 8 ? ` (first 8 of ${pages.length})` : "";

  if (!state.signedIn || !state.aiAvailable) {
    renderSourcePages(cappedPages, true);
    const box = el<HTMLDivElement>("status-line");
    box.hidden = false;
    box.replaceChildren(
      document.createTextNode(
        `${meta.fileName} · ${cappedPages.length} ink page(s) decoded${truncatedNote} (no embedded text). `,
      ),
    );
    if (state.vaultAvailable) {
      const a = document.createElement("a");
      a.className = "ic-inline-signin";
      a.href = "/auth/login";
      a.textContent = "Sign in to transcribe with AI";
      box.appendChild(a);
    }
    return;
  }

  renderSourcePages(cappedPages, false);
  const convertBtn = el<HTMLButtonElement>("convert-btn");
  convertBtn.disabled = true;
  convertBtn.textContent = `Reading ${cappedPages.length}p…`;
  setNotice(`${meta.fileName} · reading ${cappedPages.length} handwritten page(s)${truncatedNote}…`);

  try {
    const res = await fetch("/api/capture/ocr", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pages: cappedPages }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      text?: string;
      lines?: string[];
      linePages?: number[];
    } | null;

    if (!res.ok || !data?.ok || !data.text) {
      renderSourcePages(cappedPages, true);
      setError(data?.error ?? "Could not transcribe handwritten pages.");
      return;
    }

    const notesInput = el<HTMLTextAreaElement>("notes-input");
    notesInput.value = data.text;
    el<HTMLButtonElement>("load-sample-btn").hidden = true;

    const segments = splitRawSegmentsWithParagraphs(data.text, "lines");
    const pageByLine = new Map<string, number>();
    if (Array.isArray(data.lines) && Array.isArray(data.linePages)) {
      for (let i = 0; i < data.lines.length; i++) {
        if (!pageByLine.has(data.lines[i])) pageByLine.set(data.lines[i], data.linePages[i] ?? 1);
      }
    }
    const spans = await createVerbatimSpans(
      segments.map((s) => s.text),
      meta.sourceKind,
      state.engine,
      segments.map((s) => ({
        paragraph: s.paragraph,
        page: pageByLine.get(s.text),
      })),
    );

    // Progressive preview: immediately render offline v6-Det + BSB .leaf at ~4s while AI refines abstract sermon verses
    await routeOffline(spans, {
      sourceKind: meta.sourceKind,
      title: meta.title,
      tag: meta.tag,
    });

    setNotice(`${meta.fileName} · transcribed (${spans.length} spans), refining verses with AI…`);
    await refineWithAi();
    if (state.usedAi) {
      setNotice(`${meta.fileName} · ${cappedPages.length} page(s) · ${spans.length} spans`);
    }
  } finally {
    convertBtn.disabled = false;
    convertBtn.textContent = "Convert";
  }
}

async function handleFile(file: File): Promise<void> {
  if (!state.engine) return;
  setError(null);
  setNotice(null);
  renderSourcePages([]);
  const lower = file.name.toLowerCase();

  try {
    if (lower.endsWith(".note") || lower.endsWith(".mark")) {
      const parsed = parseSupernoteBinary(await file.arrayBuffer(), { decodeBitmaps: true });
      const bmpByPage = new Map(parsed.bitmaps.map((b) => [b.page, b]));
      const cleanTitle = file.name.replace(/\.(note|mark)$/i, "");
      if (!parsed.hasRecognitionText) {
        const inkPages = parsed.bitmaps
          .filter(bitmapHasInk)
          .map((bm) => ({ page: bm.page, dataUrl: bitmapToPaperDataUrl(bm) }));
        await transcribeInkPages(inkPages, {
          fileName: file.name,
          title: cleanTitle,
          sourceKind: "supernote_ink",
          tag: "#supernote",
        });
        return;
      }
      const rawLines = parsed.textElements.map((e) => e.text);
      el<HTMLTextAreaElement>("notes-input").value = rawLines.join("\n");
      el<HTMLButtonElement>("load-sample-btn").hidden = true;
      const extras = parsed.textElements.map((e) => ({
        page: e.page,
        bbox: e.bbox,
        cropDataUrl: sliceBitmapCropDataUrl(bmpByPage.get(e.page), e.bbox),
      }));
      const spans = await createVerbatimSpans(rawLines, "supernote_rtr", state.engine, extras);
      setNotice(`${file.name} · ${spans.length} lines`);
      await routeOffline(spans, {
        sourceKind: "supernote_rtr",
        title: cleanTitle,
        tag: "#supernote",
      });
      return;
    }

    if (/\.(png|jpe?g|webp)$/i.test(lower)) {
      const dataUrl = await imageFileToDataUrl(file);
      await transcribeInkPages([{ page: 1, dataUrl }], {
        fileName: file.name,
        title: file.name.replace(/\.(png|jpe?g|webp)$/i, ""),
        sourceKind: "supernote_ink",
        tag: "#capture",
      });
      return;
    }

    if (lower.endsWith(".rmdoc")) {
      const rm = await parseRemarkableRmdoc(await file.arrayBuffer(), file.name);
      if (rm.lines.length === 0) {
        setNotice(`${rm.title}: ${rm.pageCount} raw stroke page(s) — export text from reMarkable first.`);
        return;
      }
      el<HTMLTextAreaElement>("notes-input").value = rm.lines.join("\n");
      const spans = await createVerbatimSpans(rm.lines, "remarkable_rmdoc", state.engine);
      setNotice(`${rm.title} · ${spans.length} lines`);
      await routeOffline(spans, {
        sourceKind: "remarkable_rmdoc",
        title: rm.title,
        tag: "#remarkable",
      });
      return;
    }

    const rm = parseRemarkableText(await file.text(), file.name.replace(/\.(txt|md)$/i, ""));
    el<HTMLTextAreaElement>("notes-input").value = rm.lines.join("\n");
    const spans = await createVerbatimSpans(rm.lines, "remarkable_text", state.engine);
    setNotice(`${file.name} · ${spans.length} lines`);
    await routeOffline(spans, {
      sourceKind: "remarkable_text",
      title: rm.title,
      tag: "#remarkable",
    });
  } catch (err) {
    setError(err instanceof Error ? err.message : "Could not read file.");
  }
}

async function boot(): Promise<void> {
  const [engine, meRes] = await Promise.all([
    getBrowserInterleaf(),
    fetch("/api/capture/me")
      .then((r) =>
        r.json().catch(() => null) as Promise<{
          signedIn?: boolean;
          actor?: string;
          aiAvailable?: boolean;
          vaultAvailable?: boolean;
        } | null>,
      )
      .catch(() => null),
  ]);
  state.engine = engine;
  if (meRes) {
    state.signedIn = Boolean(meRes.signedIn);
    state.actor = typeof meRes.actor === "string" ? meRes.actor : "human:reader";
    state.aiAvailable = Boolean(meRes.aiAvailable);
    state.vaultAvailable = Boolean(meRes.vaultAvailable);
  }

  const userEl = el<HTMLSpanElement>("user-name");
  const authLink = el<HTMLAnchorElement>("auth-link");
  if (state.signedIn) {
    userEl.textContent = state.actor.replace(/^human:/, "");
    userEl.hidden = false;
  }
  if (state.vaultAvailable) {
    authLink.hidden = false;
    authLink.href = state.signedIn ? "/auth/logout" : "/auth/login";
    if (state.signedIn) {
      authLink.classList.add("ic-link-icon");
      authLink.title = "Sign out";
      authLink.setAttribute("aria-label", "Sign out");
      authLink.replaceChildren(makeSvgIcon(LOGOUT_ICON_PATH, 15));
    } else {
      authLink.textContent = "Sign in";
    }
  }

  const authErr = new URLSearchParams(window.location.search).get("auth_error");
  if (authErr) setError(`Sign-in failed (${authErr}).`);

  const notesInput = el<HTMLTextAreaElement>("notes-input");
  const sampleBtn = el<HTMLButtonElement>("load-sample-btn");
  const syncSampleVisibility = () => {
    sampleBtn.hidden = notesInput.value.trim().length > 0;
  };
  notesInput.addEventListener("input", syncSampleVisibility);

  sampleBtn.addEventListener("click", () => {
    notesInput.value = SAMPLE_NOTES;
    syncSampleVisibility();
  });

  el("convert-btn").addEventListener("click", async () => {
    const segments = splitRawSegmentsWithParagraphs(notesInput.value, "lines");
    if (segments.length === 0) {
      setError("Paste notes, drop a file, or tap Mic first.");
      return;
    }
    const spans = await createVerbatimSpans(
      segments.map((s) => s.text),
      "text",
      state.engine!,
      segments.map((s) => ({ paragraph: s.paragraph })),
    );
    await routeOffline(spans, {
      sourceKind: "text",
      title: "Study Capture",
      tag: "#capture",
    });
  });

  el("refine-ai-btn").addEventListener("click", () => {
    void refineWithAi();
  });

  // Voice button — client-side SpeechRecognition ($0, no sign-in) first, server Whisper fallback
  const recBtn = el<HTMLButtonElement>("record-btn");
  const recLbl = el<HTMLSpanElement>("record-label");
  let voiceBaseText = "";
  recBtn.addEventListener("click", async () => {
    setError(null);
    setNotice(null);

    if (LiveSpeechTranscriber.isSupported()) {
      if (!liveSpeech.isRecording) {
        voiceBaseText = notesInput.value.trimEnd();
        try {
          liveSpeech.start({
            onTick: (sec) => {
              recLbl.hidden = false;
              recLbl.textContent = formatTimer(sec);
            },
            onTranscript: (spoken) => {
              notesInput.value = voiceBaseText && spoken ? `${voiceBaseText}\n${spoken}` : spoken || voiceBaseText;
              syncSampleVisibility();
            },
            onError: (msg) => {
              recBtn.dataset.recording = "false";
              recLbl.hidden = true;
              recLbl.textContent = "";
              setError(msg);
            },
          });
          recBtn.dataset.recording = "true";
        } catch (err) {
          recBtn.dataset.recording = "false";
          recLbl.hidden = true;
          recLbl.textContent = "";
          setError(err instanceof Error ? err.message : "Microphone unavailable.");
        }
        return;
      }

      const spoken = liveSpeech.stop();
      recBtn.dataset.recording = "false";
      recLbl.hidden = true;
      recLbl.textContent = "";
      const fullText = voiceBaseText && spoken ? `${voiceBaseText}\n${spoken}` : spoken || voiceBaseText;
      if (fullText) {
        notesInput.value = fullText;
        syncSampleVisibility();
        const hint = el<HTMLInputElement>("chapter-hint").value.trim();
        const segments = splitRawSegmentsWithParagraphs(fullText, "voice");
        const spans = await createVerbatimSpans(
          segments.map((s) => s.text),
          "voice",
          state.engine!,
          segments.map((s) => ({ paragraph: s.paragraph })),
        );
        await routeOffline(spans, {
          sourceKind: "voice",
          title: hint ? `Voice — ${hint}` : "Voice Note",
          tag: "#voice",
        });
      }
      return;
    }

    // Fallback for browsers without SpeechRecognition (e.g. Firefox) -> server Whisper when signed in
    if (!recorder.isRecording) {
      if (!state.signedIn) {
        setError("Live browser voice isn't supported here — sign in for Whisper voice or paste notes.");
        return;
      }
      try {
        await recorder.start((sec) => {
          recLbl.hidden = false;
          recLbl.textContent = formatTimer(sec);
        });
        recBtn.dataset.recording = "true";
      } catch (err) {
        setError(err instanceof Error ? err.message : "Microphone unavailable.");
      }
      return;
    }

    try {
      recBtn.disabled = true;
      recLbl.hidden = false;
      recLbl.textContent = "…";
      const blob = await recorder.stop();
      recBtn.dataset.recording = "false";

      const form = new FormData();
      form.append("audio", blob, "reflection.webm");
      form.append("precision", state.precision);
      const hint = el<HTMLInputElement>("chapter-hint").value.trim();
      if (hint) form.append("chapterHint", hint);

      const res = await fetch("/api/capture/transcribe", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        transcript?: string;
        spans?: VerbatimSpan[];
      } | null;

      if (!res.ok || !data?.ok || !data.spans) {
        setError(data?.error ?? "Sign in to transcribe voice.");
      } else {
        if (data.transcript) {
          notesInput.value = data.transcript;
          syncSampleVisibility();
        }
        await routeOffline(data.spans, {
          sourceKind: "voice",
          title: hint ? `Voice — ${hint}` : "Voice Note",
          tag: "#voice",
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Voice capture failed.");
    } finally {
      recBtn.disabled = false;
      recLbl.hidden = true;
      recLbl.textContent = "";
    }
  });

  // File picker + full-box drag & drop
  const fileInput = el<HTMLInputElement>("file-input");
  const dropzone = el<HTMLElement>("dropzone");
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    fileInput.value = "";
    if (f) void handleFile(f);
  });
  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.dataset.drag = "true";
  });
  dropzone.addEventListener("dragleave", () => {
    dropzone.dataset.drag = "false";
  });
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.dataset.drag = "false";
    const f = e.dataTransfer?.files?.[0];
    if (f) void handleFile(f);
  });

  // Precision toggle
  document.querySelectorAll<HTMLButtonElement>("[data-precision]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.precision = btn.dataset.precision === "chapter" ? "chapter" : "verse";
      document.querySelectorAll<HTMLButtonElement>("[data-precision]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.precision === state.precision));
      });
      await recompileAndRender();
    });
  });

  // Quiet options toggle inside composer toolbar
  const optionsBtn = el<HTMLButtonElement>("options-btn");
  const optionsPanel = el<HTMLDivElement>("options-panel");
  optionsBtn.addEventListener("click", () => {
    const nextOpen = optionsPanel.hidden;
    optionsPanel.hidden = !nextOpen;
    optionsBtn.setAttribute("aria-expanded", String(nextOpen));
  });

  // Quiet hidden option: stamp imported/converted artifacts as proposed (default on)
  const proposedToggle = el<HTMLInputElement>("proposed-toggle");
  proposedToggle.addEventListener("change", async () => {
    state.provenance = proposedToggle.checked ? "pending" : "human";
    await recompileAndRender();
  });

  // Actions
  const copyLeafBtn = el<HTMLButtonElement>("copy-leaf-btn");
  copyLeafBtn.addEventListener("click", async () => {
    if (!state.compiled) return;
    await navigator.clipboard.writeText(state.compiled.leafDocument);
    flashIconOk(copyLeafBtn);
  });

  const copyShareBtn = el<HTMLButtonElement>("copy-share-btn");
  copyShareBtn.addEventListener("click", async () => {
    if (!state.compiled) return;
    await navigator.clipboard.writeText(state.compiled.shareText || state.compiled.leafFragment);
    flashIconOk(copyShareBtn);
  });

  el("download-leaf-btn").addEventListener("click", () => {
    if (!state.compiled) return;
    const blob = new Blob([state.compiled.leafDocument], { type: "text/plain; charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "capture"}.leaf`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el("push-vault-btn").addEventListener("click", async () => {
    if (!state.compiled?.leafFragment) return;
    const btn = el<HTMLButtonElement>("push-vault-btn");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const res = await fetch("/api/capture/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leafFragment: state.compiled.leafFragment }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(err?.error ?? "Save failed.");
        btn.textContent = "Save";
      } else {
        btn.textContent = "Saved";
      }
    } finally {
      btn.disabled = false;
    }
  });
}

void boot();
