import type {
  InterleafEngine,
  MarkArtifact,
  NoteArtifact,
  ReadArtifact,
  XrefArtifact,
} from "../../../packages/interleaf/index.js";
import { extractBsbChapterTargets, loadBsbVersesForTargets } from "../core/bsb-grounding.js";
import { compileAndVerifyCapture } from "../core/compiler.js";
import { localTodayIso } from "../core/date.js";
import { extractEmbeddedPdfJpegs, parseMimeEmail } from "../core/email-mime.js";
import {
  deriveFileTitle,
  extractTransferFiles,
  partitionInputFiles,
  shouldTreatPasteAsFile,
  SUPPORTED_FILE_HINT,
} from "../core/file-input.js";
import { getBrowserInterleaf } from "../core/interleaf-bridge.js";
import {
  applyLeafMutationPreservingHeader,
  buildLeafHeaderBlock,
  formatShareTextFromParsed,
  stripLeadingLeafHeader,
  toggleLeafHeader,
  validateEditableLeaf,
  type EditableLeafValidation,
} from "../core/leaf-edit.js";
import { runBrowserOfflineOcr } from "../core/offline-ocr.js";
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
  scanCanonicalRefs,
  sha256Hex,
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

const HEADER_STORAGE_KEY = "ic_include_header";
const OFFLINE_OCR_STORAGE_KEY = "ic_offline_ocr";

function readStoredBool(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function persistStoredBool(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? "true" : "false");
  } catch {
    // ignore storage restrictions
  }
}

interface AppState {
  engine: InterleafEngine | null;
  signedIn: boolean;
  actor: string;
  aiAvailable: boolean;
  vaultAvailable: boolean;
  precision: CapturePrecision;
  provenance: ProvenanceMode;
  includeHeader: boolean;
  preferOfflineOcr: boolean;
  usedAi: boolean;
  bsbGrounded: boolean;
  searchGrounded: boolean;
  bsbVerses: BsbVerse[];
  spans: VerbatimSpan[];
  plan: Record<string, SpanRouteDecision>;
  originalSpans: VerbatimSpan[];
  originalPlan: Record<string, SpanRouteDecision>;
  userEditedSpans: boolean;
  rawLeafOverride: string | null;
  rawValidation: EditableLeafValidation | null;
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
  includeHeader: readStoredBool(HEADER_STORAGE_KEY),
  preferOfflineOcr: readStoredBool(OFFLINE_OCR_STORAGE_KEY),
  usedAi: false,
  bsbGrounded: false,
  searchGrounded: false,
  bsbVerses: [],
  spans: [],
  plan: {},
  originalSpans: [],
  originalPlan: {},
  userEditedSpans: false,
  rawLeafOverride: null,
  rawValidation: null,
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

function clonePlan(plan: Record<string, SpanRouteDecision>): Record<string, SpanRouteDecision> {
  const copy: Record<string, SpanRouteDecision> = {};
  for (const [k, v] of Object.entries(plan)) copy[k] = { ...v };
  return copy;
}

function snapshotOriginalCapture(): void {
  state.originalSpans = state.spans.map((s) => ({ ...s, detectedRefs: [...s.detectedRefs] }));
  state.originalPlan = clonePlan(state.plan);
  state.userEditedSpans = false;
  state.rawLeafOverride = null;
  state.rawValidation = null;
}

function getCompiledLeafText(): string {
  if (!state.compiled) return "";
  return state.includeHeader ? state.compiled.leafDocument : state.compiled.leafFragment;
}

function getActiveLeafText(): string {
  return state.rawLeafOverride ?? getCompiledLeafText();
}

function getHeaderBlock(): string {
  return buildLeafHeaderBlock({
    title: state.title,
    actor: state.actor,
    dateIso: state.compiled?.dateIso ?? localTodayIso(),
  });
}

function getActiveVaultFragment(): string {
  if (state.rawLeafOverride !== null) {
    return state.rawValidation?.fragmentForVault ?? stripLeadingLeafHeader(state.rawLeafOverride).trim();
  }
  return state.compiled?.leafFragment.trim() ?? "";
}

function autoSizeTextarea(ta: HTMLTextAreaElement): void {
  ta.style.height = "auto";
  ta.style.height = `${Math.max(24, ta.scrollHeight)}px`;
}

function sizeRefInput(inp: HTMLInputElement): void {
  inp.style.width = `${Math.max(7, inp.value.length + 1)}ch`;
}

function syncPrecisionButtons(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-precision]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.precision === state.precision));
  });
}

async function recompileAndRender(): Promise<void> {
  if (!state.engine || state.spans.length === 0) return;
  state.rawLeafOverride = null;
  state.rawValidation = null;
  const chapterHint = el<HTMLInputElement>("chapter-hint").value.trim() || null;
  const compiled = await compileAndVerifyCapture(state.spans, state.plan, state.engine, {
    dateIso: localTodayIso(),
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
const CLOSE_ICON_PATH = '<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />';
const OPEN_EXT_ICON_PATH =
  '<line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" />';
const ARROW_RIGHT_ICON_PATH =
  '<line x1="5" y1="12" x2="19" y2="12" /><polyline points="13 6 19 12 13 18" />';

function flashIconOk(btn: HTMLButtonElement): void {
  const original = btn.innerHTML;
  btn.dataset.ok = "true";
  btn.replaceChildren(makeSvgIcon(CHECK_ICON_PATH, 14));
  setTimeout(() => {
    delete btn.dataset.ok;
    btn.innerHTML = original;
  }, 1200);
}

function syncSumiEditorDisplay(source: string, validation: EditableLeafValidation | null): void {
  const editor = el<HTMLTextAreaElement>("leaf-editor");
  if (editor.value !== source) {
    editor.value = source;
  }
  const hlSource = source.endsWith("\n") ? `${source} ` : source;
  renderHighlightedLeaf(el("leaf-code"), hlSource, state.engine);

  const headerBtn = el<HTMLButtonElement>("header-toggle-btn");
  headerBtn.setAttribute("aria-pressed", String(state.includeHeader));

  const isEdited = state.rawLeafOverride !== null || state.userEditedSpans;
  el<HTMLButtonElement>("reset-leaf-btn").hidden = !isEdited;

  const diagEl = el<HTMLDivElement>("leaf-diagnostics");
  const errors = validation?.errors ?? [];
  if (errors.length > 0) {
    diagEl.hidden = false;
    diagEl.textContent = errors
      .slice(0, 3)
      .map((e) => `L${e.line} · ${e.code}: ${e.message}`)
      .join("\n");
  } else {
    diagEl.hidden = true;
    diagEl.textContent = "";
  }

  const sumiTag = document.querySelector<HTMLSpanElement>(".ic-sumi-tag");
  if (sumiTag) {
    if (errors.length > 0) {
      sumiTag.textContent = `.leaf · ${errors.length} error${errors.length === 1 ? "" : "s"}`;
    } else if (isEdited) {
      sumiTag.textContent = ".leaf · edited";
    } else {
      sumiTag.textContent = state.provenance === "pending" ? ".leaf · proposed" : ".leaf";
    }
  }

  const pushBtn = el<HTMLButtonElement>("push-vault-btn");
  const frag = getActiveVaultFragment();
  pushBtn.hidden = !(state.signedIn && state.vaultAvailable && frag.length > 0);
  pushBtn.disabled = errors.length > 0;
  if (pushBtn.textContent === "Saved") {
    pushBtn.textContent = "Save";
  }
}

function buildEditableRefHead(options: {
  ref: string;
  label: string;
  inferred?: boolean;
  onCommitRef: (canonicalRef: string) => void | Promise<void>;
}): HTMLDivElement {
  const head = document.createElement("div");
  head.className = "ic-card-head";

  const left = document.createElement("div");
  left.className = "ic-card-head-left";

  const refInput = document.createElement("input");
  refInput.type = "text";
  refInput.className = "ic-ref-edit";
  refInput.value = `@${options.ref}`;
  refInput.setAttribute("aria-label", `Edit reference ${options.ref}`);
  refInput.title = "Edit passage reference";
  refInput.autocomplete = "off";
  refInput.spellcheck = false;
  sizeRefInput(refInput);

  refInput.addEventListener("input", () => {
    delete refInput.dataset.invalid;
    sizeRefInput(refInput);
  });
  refInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      refInput.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      refInput.value = `@${options.ref}`;
      delete refInput.dataset.invalid;
      sizeRefInput(refInput);
      refInput.blur();
    }
  });
  refInput.addEventListener("blur", () => {
    if (!state.engine) return;
    const raw = refInput.value.trim().replace(/^@/, "");
    if (!raw || raw === options.ref) {
      refInput.value = `@${options.ref}`;
      delete refInput.dataset.invalid;
      sizeRefInput(refInput);
      return;
    }
    const parsed = state.engine.parseRef(raw);
    if (!parsed) {
      refInput.dataset.invalid = "true";
      setError(`Unknown ref: "${raw}"`);
      refInput.value = `@${options.ref}`;
      sizeRefInput(refInput);
      return;
    }
    setError(null);
    void options.onCommitRef(parsed.canonical);
  });

  const lblSpan = document.createElement("span");
  lblSpan.className = "ic-ref-label";
  lblSpan.textContent = options.label;

  left.appendChild(refInput);
  left.appendChild(lblSpan);
  head.appendChild(left);

  const right = document.createElement("div");
  right.className = "ic-card-head-right";

  if (options.inferred) {
    const badge = document.createElement("span");
    badge.className = "ic-inferred-ico";
    badge.title = "Inferred reference";
    badge.setAttribute("aria-label", "Inferred reference");
    badge.appendChild(makeSvgIcon(SPARKLE_ICON_PATH, 13));
    right.appendChild(badge);
  }

  const openLink = document.createElement("a");
  openLink.className = "ic-card-open";
  openLink.href = interleafReaderUrl(options.ref);
  openLink.target = "_blank";
  openLink.rel = "noopener";
  openLink.title = `Open ${options.label} in Interleaf Reader`;
  openLink.setAttribute("aria-label", `Open ${options.label} in Interleaf Reader`);
  openLink.appendChild(makeSvgIcon(OPEN_EXT_ICON_PATH, 13));
  right.appendChild(openLink);

  head.appendChild(right);
  return head;
}

function buildRemoveButton(title: string, onClick: () => void | Promise<void>): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ic-row-remove";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.appendChild(makeSvgIcon(CLOSE_ICON_PATH, 13));
  btn.addEventListener("click", () => {
    void onClick();
  });
  return btn;
}

function buildXrefRow(
  toRef: string,
  rel: string,
  onRemove: () => void | Promise<void>,
): HTMLDivElement {
  const xrRow = document.createElement("div");
  xrRow.className = "ic-xref";

  const main = document.createElement("span");
  main.className = "ic-xref-main";
  main.appendChild(document.createTextNode("xref"));
  main.appendChild(makeSvgIcon(ARROW_RIGHT_ICON_PATH, 12));
  const xrLink = document.createElement("a");
  xrLink.className = "ic-xref-link";
  xrLink.href = interleafReaderUrl(toRef);
  xrLink.target = "_blank";
  xrLink.rel = "noopener";
  xrLink.title = `Open ${toRef} in Interleaf Reader`;
  xrLink.textContent = toRef;
  main.appendChild(xrLink);
  if (rel !== "see") {
    main.appendChild(document.createTextNode(`(${rel})`));
  }
  xrRow.appendChild(main);
  xrRow.appendChild(buildRemoveButton("Remove cross-reference", onRemove));
  return xrRow;
}

function replaceBlockAnchorRef(source: string, firstArtifactLine: number, oldRef: string, newRef: string): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const target = `@${oldRef}`;
  const startIdx = Math.min(lines.length - 1, Math.max(0, firstArtifactLine - 1));
  for (let i = startIdx; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed === target) {
      lines[i] = lines[i].replace(target, `@${newRef}`);
      return lines.join("\n");
    }
    if (trimmed.startsWith("@")) break;
  }
  return source;
}

function renderRawEditedCards(validation: EditableLeafValidation): void {
  const engine = state.engine;
  if (!engine) return;
  const blocksEl = el<HTMLDivElement>("blocks-container");
  blocksEl.innerHTML = "";

  const order: string[] = [];
  const groups = new Map<
    string,
    {
      firstLine: number;
      notes: NoteArtifact[];
      xrefs: XrefArtifact[];
      marks: MarkArtifact[];
      reads: ReadArtifact[];
    }
  >();

  const ensure = (ref: string, line: number) => {
    let g = groups.get(ref);
    if (!g) {
      g = { firstLine: line, notes: [], xrefs: [], marks: [], reads: [] };
      groups.set(ref, g);
      order.push(ref);
    } else if (line < g.firstLine) {
      g.firstLine = line;
    }
    return g;
  };

  for (const art of validation.parsed.artifacts) {
    if (art.kind === "note") ensure(art.ref, art.line).notes.push(art);
    else if (art.kind === "xref") ensure(art.from, art.line).xrefs.push(art);
    else if (art.kind === "mark") ensure(art.ref, art.line).marks.push(art);
    else if (art.kind === "read") ensure(art.ref, art.line).reads.push(art);
  }

  for (const ref of order) {
    const g = groups.get(ref)!;
    const card = document.createElement("article");
    card.className = "ic-card";

    card.appendChild(
      buildEditableRefHead({
        ref,
        label: engine.humanRefLabel(ref),
        onCommitRef: (nextRef) => {
          if (state.rawLeafOverride === null) return;
          const updated = replaceBlockAnchorRef(state.rawLeafOverride, g.firstLine, ref, nextRef);
          applyRawLeafEdit(updated);
        },
      }),
    );

    for (const xr of g.xrefs) {
      card.appendChild(
        buildXrefRow(xr.to, xr.rel, () => {
          if (state.rawLeafOverride === null || !state.engine) return;
          const updated = applyLeafMutationPreservingHeader(
            state.rawLeafOverride,
            state.actor,
            (probe, off) =>
              state.engine!.applyMutation({
                op: "deleteLines",
                source: probe,
                startLine: xr.line + off,
                endLine: xr.endLine + off,
              }),
          );
          applyRawLeafEdit(updated);
        }),
      );
    }

    for (const mk of g.marks) {
      const row = document.createElement("div");
      row.className = "ic-xref";
      const chip = document.createElement("span");
      chip.className = "ic-mark-chip";
      chip.textContent = mk.quote ? `mark ${mk.style} "${mk.quote}"` : `mark ${mk.style}`;
      row.appendChild(chip);
      row.appendChild(
        buildRemoveButton("Remove mark", () => {
          if (state.rawLeafOverride === null || !state.engine) return;
          const updated = applyLeafMutationPreservingHeader(
            state.rawLeafOverride,
            state.actor,
            (probe, off) =>
              state.engine!.applyMutation({
                op: "deleteLines",
                source: probe,
                startLine: mk.line + off,
                endLine: mk.endLine + off,
              }),
          );
          applyRawLeafEdit(updated);
        }),
      );
      card.appendChild(row);
    }

    for (const note of g.notes) {
      const row = document.createElement("div");
      row.className = "ic-line-row";

      const ta = document.createElement("textarea");
      ta.className = "ic-line-edit";
      ta.rows = 1;
      ta.value = note.text;
      ta.setAttribute("aria-label", `Edit note for ${ref}`);
      ta.addEventListener("input", () => autoSizeTextarea(ta));
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          ta.value = note.text;
          autoSizeTextarea(ta);
          ta.blur();
        }
      });
      ta.addEventListener("blur", () => {
        if (state.rawLeafOverride === null || !state.engine) return;
        const nextText = ta.value.trim();
        if (nextText === note.text.trim()) return;
        const updated = applyLeafMutationPreservingHeader(
          state.rawLeafOverride,
          state.actor,
          (probe, off) =>
            nextText
              ? state.engine!.applyMutation({
                  op: "updateNoteLines",
                  source: probe,
                  startLine: note.line + off,
                  endLine: note.endLine + off,
                  nextText,
                })
              : state.engine!.applyMutation({
                  op: "deleteLines",
                  source: probe,
                  startLine: note.line + off,
                  endLine: note.endLine + off,
                }),
        );
        applyRawLeafEdit(updated);
      });

      row.appendChild(ta);
      row.appendChild(
        buildRemoveButton("Remove note", () => {
          if (state.rawLeafOverride === null || !state.engine) return;
          const updated = applyLeafMutationPreservingHeader(
            state.rawLeafOverride,
            state.actor,
            (probe, off) =>
              state.engine!.applyMutation({
                op: "deleteLines",
                source: probe,
                startLine: note.line + off,
                endLine: note.endLine + off,
              }),
          );
          applyRawLeafEdit(updated);
        }),
      );
      card.appendChild(row);
      requestAnimationFrame(() => autoSizeTextarea(ta));
    }

    blocksEl.appendChild(card);
  }
}

function applyRawLeafEdit(nextSource: string, opts: { fromEditorInput?: boolean } = {}): void {
  if (!state.engine) return;
  state.rawLeafOverride = nextSource;
  const validation = validateEditableLeaf(nextSource, state.engine, state.actor);
  state.rawValidation = validation;

  const summaryEl = el("proof-summary");
  summaryEl.replaceChildren();
  const artifactCount = validation.parsed.artifacts.length;
  if (validation.errors.length === 0) {
    summaryEl.appendChild(makeSvgIcon(CHECK_ICON_PATH, 13));
    summaryEl.appendChild(document.createTextNode(`${artifactCount} · edited`));
  } else {
    summaryEl.textContent = `${validation.errors.length} error${validation.errors.length === 1 ? "" : "s"}`;
  }
  el("proof-detail").textContent =
    validation.errors.length === 0
      ? `interleaf check: 0 errors · ${artifactCount} artifact${artifactCount === 1 ? "" : "s"} · manually edited`
      : validation.errors.map((e) => `L${e.line} ${e.code}: ${e.message}`).join("; ");

  syncSumiEditorDisplay(nextSource, validation);
  if (!opts.fromEditorInput || validation.errors.length === 0) {
    renderRawEditedCards(validation);
  }
}

function renderResult(compiled: CompiledCaptureResult): void {
  el("result-section").hidden = false;

  const kept = compiled.proof.keptNoteSpans + compiled.proof.keptXrefSpans;
  const usedOffline = !state.usedAi || compiled.fallbackUsed;
  const modeTag = state.userEditedSpans ? "edited" : usedOffline ? "offline" : "AI";
  const summaryEl = el("proof-summary");
  summaryEl.replaceChildren();
  if (compiled.proof.passed) {
    summaryEl.appendChild(makeSvgIcon(CHECK_ICON_PATH, 13));
    summaryEl.appendChild(document.createTextNode(`${kept} · ${modeTag}`));
  } else {
    summaryEl.textContent = `${compiled.proof.diagnostics.length} diagnostic(s)`;
  }
  el("proof-detail").textContent =
    (state.userEditedSpans
      ? "manually edited · "
      : `SHA-256 byte identity: ${compiled.proof.byteIdentityVerified ? "pass" : "fail"} · `) +
    `interleaf check: ${compiled.proof.leafCheckPassed ? "0 errors" : compiled.proof.diagnostics.join("; ")} · ` +
    `spans: ${kept} kept, ${compiled.proof.filteredSpans} skipped, ${compiled.proof.headerSpans} headings` +
    (usedOffline
      ? state.searchGrounded
        ? " · offline WASM + 31k-verse v6-Det"
        : " · offline WASM router"
      : " · AI router") +
    (state.bsbGrounded ? " · BSB-grounded" : "") +
    (compiled.detectedNoteDate ? ` · note date ${compiled.detectedNoteDate}` : "");
  el("result-signin-link").hidden = !(usedOffline && !state.signedIn && state.vaultAvailable);
  const refineBtn = el<HTMLButtonElement>("refine-ai-btn");
  refineBtn.hidden = !(usedOffline && state.signedIn && state.aiAvailable && state.spans.length > 0);

  const blocksEl = el<HTMLDivElement>("blocks-container");
  blocksEl.innerHTML = "";

  for (const blk of compiled.blocks) {
    const card = document.createElement("article");
    card.className = "ic-card";

    card.appendChild(
      buildEditableRefHead({
        ref: blk.ref,
        label: blk.label,
        inferred: blk.inferredAnchor,
        onCommitRef: async (canonicalRef) => {
          const spanIds = new Set<number>([
            ...blk.noteSpans.map((s) => s.id),
            ...blk.xrefs.map((x) => x.spanId),
          ]);
          for (const id of spanIds) {
            const key = `s${id}`;
            const cur = state.plan[key];
            if (cur) {
              state.plan[key] = { ...cur, ref: canonicalRef };
            }
          }
          // If the user explicitly typed a verse-level ref while in chapter mode, switch to verse mode
          if (state.precision === "chapter" && /\.\d+\.\d/.test(canonicalRef)) {
            state.precision = "verse";
            syncPrecisionButtons();
          }
          state.userEditedSpans = true;
          await recompileAndRender();
        },
      }),
    );

    for (const xr of blk.xrefs) {
      card.appendChild(
        buildXrefRow(xr.toRef, xr.rel, async () => {
          const key = `s${xr.spanId}`;
          const cur = state.plan[key];
          if (cur?.kind === "xref") {
            state.plan[key] = {
              kind: "filter",
              ref: "",
              to_ref: "",
              rel: "see",
              confidence: "high",
              filter_reason: "non_scripture_clutter",
            };
          } else {
            if (cur && cur.to_ref === xr.toRef) {
              state.plan[key] = { ...cur, to_ref: "", rel: "see" };
            }
            const idx = state.spans.findIndex((s) => s.id === xr.spanId);
            if (idx >= 0) {
              const sp = state.spans[idx];
              state.spans[idx] = {
                ...sp,
                detectedRefs: sp.detectedRefs.filter((r) => r !== xr.toRef),
              };
            }
          }
          state.userEditedSpans = true;
          await recompileAndRender();
        }),
      );
    }

    for (const sp of blk.noteSpans) {
      if (sp.cropDataUrl) {
        const img = document.createElement("img");
        img.className = "ic-ink-crop";
        img.src = sp.cropDataUrl;
        img.alt = "Original handwriting crop";
        card.appendChild(img);
      }
      const row = document.createElement("div");
      row.className = "ic-line-row";

      const ta = document.createElement("textarea");
      ta.className = "ic-line-edit";
      ta.rows = 1;
      ta.value = sp.rawText;
      ta.setAttribute("aria-label", `Edit note line for ${blk.ref}`);
      ta.addEventListener("input", () => autoSizeTextarea(ta));
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          ta.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          ta.value = sp.rawText;
          autoSizeTextarea(ta);
          ta.blur();
        }
      });
      ta.addEventListener("blur", async () => {
        if (!state.engine) return;
        const nextText = ta.value.replace(/\r?\n+/g, " ").trim();
        if (nextText === sp.rawText) return;
        if (!nextText) {
          state.plan[`s${sp.id}`] = {
            kind: "filter",
            ref: "",
            to_ref: "",
            rel: "see",
            confidence: "high",
            filter_reason: "non_scripture_clutter",
          };
          state.userEditedSpans = true;
          await recompileAndRender();
          return;
        }
        const idx = state.spans.findIndex((s) => s.id === sp.id);
        if (idx >= 0) {
          const nextSha = await sha256Hex(nextText);
          const nextRefs = scanCanonicalRefs(nextText, state.engine);
          state.spans[idx] = {
            ...state.spans[idx],
            rawText: nextText,
            sha256: nextSha,
            detectedRefs: nextRefs,
          };
          state.userEditedSpans = true;
          await recompileAndRender();
        }
      });

      row.appendChild(ta);
      row.appendChild(
        buildRemoveButton("Move line to skipped", async () => {
          state.plan[`s${sp.id}`] = {
            kind: "filter",
            ref: "",
            to_ref: "",
            rel: "see",
            confidence: "high",
            filter_reason: "non_scripture_clutter",
          };
          state.userEditedSpans = true;
          await recompileAndRender();
        }),
      );
      card.appendChild(row);
      requestAnimationFrame(() => autoSizeTextarea(ta));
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
      const commitRescue = async () => {
        if (!state.engine) return;
        const parsed = state.engine.parseRef(refInput.value.trim().replace(/^@/, ""));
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
        state.userEditedSpans = true;
        await recompileAndRender();
      };
      refInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void commitRescue();
        }
      });
      btn.addEventListener("click", () => {
        void commitRescue();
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

  syncSumiEditorDisplay(getCompiledLeafText(), null);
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
    snapshotOriginalCapture();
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
    snapshotOriginalCapture();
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
  const useCloudOcr = state.signedIn && state.aiAvailable && !state.preferOfflineOcr;

  renderSourcePages(cappedPages, false);
  const convertBtn = el<HTMLButtonElement>("convert-btn");
  convertBtn.disabled = true;
  convertBtn.textContent = `Reading ${cappedPages.length}p…`;

  try {
    let ocrText = "";
    let ocrLines: readonly string[] = [];
    let ocrLinePages: readonly number[] = [];
    let usedOfflineOcr = !useCloudOcr;

    if (useCloudOcr) {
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

        if (res.ok && data?.ok && data.text) {
          ocrText = data.text;
          ocrLines = Array.isArray(data.lines) ? data.lines : [];
          ocrLinePages = Array.isArray(data.linePages) ? data.linePages : [];
        } else {
          usedOfflineOcr = true;
        }
      } catch {
        usedOfflineOcr = true;
      }
    }

    if (usedOfflineOcr) {
      try {
        const offline = await runBrowserOfflineOcr(cappedPages, {
          onProgress: (msg) => setNotice(`${meta.fileName} · ${msg}`),
        });
        ocrText = offline.text;
        ocrLines = offline.lines;
        ocrLinePages = offline.linePages;
      } catch (err) {
        renderSourcePages(cappedPages, true);
        setError(
          err instanceof Error
            ? `Offline OCR failed (${err.message}).`
            : "Could not transcribe handwritten pages offline.",
        );
        return;
      }
    }

    if (!ocrText.trim()) {
      renderSourcePages(cappedPages, true);
      setError("No handwritten or printed text detected on these pages.");
      return;
    }

    const notesInput = el<HTMLTextAreaElement>("notes-input");
    notesInput.value = ocrText;
    el<HTMLButtonElement>("load-sample-btn").hidden = true;

    const segments = splitRawSegmentsWithParagraphs(ocrText, "lines");
    const pageByLine = new Map<string, number>();
    for (let i = 0; i < ocrLines.length; i++) {
      if (!pageByLine.has(ocrLines[i])) pageByLine.set(ocrLines[i], ocrLinePages[i] ?? 1);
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

    // Progressive preview: immediately render offline v6-Det + BSB .leaf while AI optionally refines verses
    await routeOffline(spans, {
      sourceKind: meta.sourceKind,
      title: meta.title,
      tag: meta.tag,
    });

    if (useCloudOcr && !usedOfflineOcr) {
      setNotice(`${meta.fileName} · transcribed (${spans.length} spans), refining verses with AI…`);
      await refineWithAi();
      if (state.usedAi) {
        setNotice(`${meta.fileName} · ${cappedPages.length} page(s) · ${spans.length} spans`);
      }
    } else {
      setNotice(
        `${meta.fileName} · ${cappedPages.length} page(s)${truncatedNote} · ${spans.length} spans (offline OCR)`,
      );
    }
  } finally {
    convertBtn.disabled = false;
    convertBtn.textContent = "Convert";
  }
}

async function handleFiles(
  fileList: FileList | readonly File[],
  options: { fromPaste?: boolean } = {},
): Promise<void> {
  if (!state.engine) return;
  const partitioned = partitionInputFiles(Array.from(fileList));
  if (partitioned.kind === "empty") return;
  setError(null);
  setNotice(null);
  renderSourcePages([]);

  if (partitioned.kind === "unsupported") {
    setError(`Unsupported file (${partitioned.names.join(", ")}) — use ${SUPPORTED_FILE_HINT}.`);
    return;
  }

  try {
    if (partitioned.kind === "image_batch") {
      const capped = partitioned.files.slice(0, 8);
      const pages = await Promise.all(
        capped.map(async (f, idx) => ({ page: idx + 1, dataUrl: await imageFileToDataUrl(f) })),
      );
      const firstTitle = deriveFileTitle(
        capped[0],
        options.fromPaste ? "Pasted Notes" : "Captured Notes",
      );
      await transcribeInkPages(pages, {
        fileName: `${capped.length} image${capped.length === 1 ? "" : "s"}`,
        title: firstTitle,
        sourceKind: "supernote_ink",
        tag: "#capture",
      });
      return;
    }

    const { file, fileKind } = partitioned;
    const displayName = file.name || (options.fromPaste ? "Pasted image" : "Captured file");

    if (fileKind === "supernote") {
      const parsed = parseSupernoteBinary(await file.arrayBuffer(), { decodeBitmaps: true });
      const bmpByPage = new Map(parsed.bitmaps.map((b) => [b.page, b]));
      const cleanTitle = deriveFileTitle(file, "Supernote Notes");
      if (!parsed.hasRecognitionText) {
        const inkPages = parsed.bitmaps
          .filter(bitmapHasInk)
          .map((bm) => ({ page: bm.page, dataUrl: bitmapToPaperDataUrl(bm) }));
        await transcribeInkPages(inkPages, {
          fileName: displayName,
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
      setNotice(`${displayName} · ${spans.length} lines`);
      await routeOffline(spans, {
        sourceKind: "supernote_rtr",
        title: cleanTitle,
        tag: "#supernote",
      });
      return;
    }

    if (fileKind === "image") {
      const dataUrl = await imageFileToDataUrl(file);
      await transcribeInkPages([{ page: 1, dataUrl }], {
        fileName: displayName,
        title: deriveFileTitle(file, options.fromPaste ? "Pasted Note" : "Captured Image"),
        sourceKind: "supernote_ink",
        tag: "#capture",
      });
      return;
    }

    if (fileKind === "remarkable_rmdoc") {
      const rm = await parseRemarkableRmdoc(await file.arrayBuffer(), file.name || "notebook.rmdoc");
      if (rm.lines.length === 0) {
        setNotice(`${rm.title}: ${rm.pageCount} raw stroke page(s) — export text from reMarkable first.`);
        return;
      }
      el<HTMLTextAreaElement>("notes-input").value = rm.lines.join("\n");
      el<HTMLButtonElement>("load-sample-btn").hidden = true;
      const spans = await createVerbatimSpans(rm.lines, "remarkable_rmdoc", state.engine);
      setNotice(`${rm.title} · ${spans.length} lines`);
      await routeOffline(spans, {
        sourceKind: "remarkable_rmdoc",
        title: rm.title,
        tag: "#remarkable",
      });
      return;
    }

    if (fileKind === "email") {
      const parsedEmail = parseMimeEmail(new Uint8Array(await file.arrayBuffer()));
      const emailTitle = parsedEmail.cleanedSubject || deriveFileTitle(file, "Emailed Notes");
      const subjectRef =
        (parsedEmail.cleanedSubject && state.engine.parseRef(parsedEmail.cleanedSubject)?.canonical) ||
        scanCanonicalRefs(parsedEmail.cleanedSubject, state.engine)[0] ||
        "";
      if (subjectRef) {
        const hintEl = el<HTMLInputElement>("chapter-hint");
        if (!hintEl.value.trim()) hintEl.value = subjectRef;
      }
      const tag = parsedEmail.subjectTags[0] ?? "#email";

      const snAtt = parsedEmail.attachments.find((a) => a.kind === "supernote");
      if (snAtt) {
        const snFile = new File([new Uint8Array(snAtt.bytes)], snAtt.filename || "notes.note");
        await handleFiles([snFile]);
        return;
      }
      const rmAtt = parsedEmail.attachments.find((a) => a.kind === "remarkable_rmdoc");
      if (rmAtt) {
        const rmFile = new File([new Uint8Array(rmAtt.bytes)], rmAtt.filename || "notes.rmdoc");
        await handleFiles([rmFile]);
        return;
      }
      const attachedImgs = parsedEmail.attachments
        .filter((a) => a.kind === "image" && (!a.inline || (!parsedEmail.cleanedBody && a.bytes.byteLength >= 4096)))
        .slice(0, 8);
      if (attachedImgs.length > 0) {
        const imgFiles = attachedImgs.map(
          (a, idx) => new File([new Uint8Array(a.bytes)], a.filename || `page-${idx + 1}.png`, { type: a.contentType }),
        );
        await handleFiles(imgFiles);
        return;
      }
      const pdfJpegs: File[] = [];
      for (const pdfAtt of parsedEmail.attachments.filter((a) => a.kind === "pdf")) {
        for (const jpg of extractEmbeddedPdfJpegs(pdfAtt.bytes, 8 - pdfJpegs.length)) {
          pdfJpegs.push(new File([new Uint8Array(jpg)], `pdf-page-${pdfJpegs.length + 1}.jpg`, { type: "image/jpeg" }));
        }
      }
      if (pdfJpegs.length > 0 && !parsedEmail.cleanedBody) {
        await handleFiles(pdfJpegs);
        return;
      }

      const txtAtt = parsedEmail.attachments.find((a) => a.kind === "text");
      const emailText =
        parsedEmail.cleanedBody ||
        (txtAtt ? new TextDecoder("utf-8", { fatal: false }).decode(txtAtt.bytes) : "");
      if (!emailText.trim()) {
        const hasPdf = parsedEmail.attachments.some((a) => a.kind === "pdf");
        setError(
          hasPdf
            ? `${displayName}: vector PDF attachments aren't parsed in browser yet — resend as PNG or Text.`
            : `${displayName}: no readable note text found in email.`,
        );
        return;
      }
      el<HTMLTextAreaElement>("notes-input").value = emailText;
      el<HTMLButtonElement>("load-sample-btn").hidden = true;
      const segments = splitRawSegmentsWithParagraphs(emailText, "lines");
      const spans = await createVerbatimSpans(
        segments.map((s) => s.text),
        "text",
        state.engine,
        segments.map((s) => ({ paragraph: s.paragraph })),
      );
      setNotice(`${displayName} · ${spans.length} lines`);
      await routeOffline(spans, {
        sourceKind: "text",
        title: emailTitle,
        tag,
      });
      return;
    }

    const rm = parseRemarkableText(
      await file.text(),
      deriveFileTitle(file, options.fromPaste ? "Pasted Notes" : "Study Notes"),
    );
    el<HTMLTextAreaElement>("notes-input").value = rm.lines.join("\n");
    el<HTMLButtonElement>("load-sample-btn").hidden = true;
    const spans = await createVerbatimSpans(rm.lines, "remarkable_text", state.engine);
    setNotice(`${displayName} · ${spans.length} lines`);
    await routeOffline(spans, {
      sourceKind: "remarkable_text",
      title: rm.title,
      tag: "#remarkable",
    });
  } catch (err) {
    setError(err instanceof Error ? err.message : "Could not read file.");
  }
}

interface EmailIngestRecentItem {
  id: string;
  at: number;
  subject: string;
  from: string;
  status: "ingested" | "duplicate" | "skipped" | "unsupported" | "error";
  added: number;
  sourceKind: string;
  detail: string;
}

interface EmailIngestPayload {
  ok?: boolean;
  enabled?: boolean;
  token?: string | null;
  address?: string | null;
  emailDomain?: string;
  emailRoutingConfigured?: boolean;
  count?: number;
  recent?: EmailIngestRecentItem[];
  error?: string;
}

function formatShortEpoch(sec: number): string {
  try {
    return new Date(sec * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function setupEmailIngestPanel(): void {
  const toggleBtn = el<HTMLButtonElement>("email-ingest-btn");
  const panel = el<HTMLElement>("email-panel");
  const closeBtn = el<HTMLButtonElement>("email-close-btn");
  const statusPill = el<HTMLSpanElement>("email-status-pill");
  const routingPill = el<HTMLSpanElement>("email-routing-pill");
  const disabledView = el<HTMLDivElement>("email-disabled-view");
  const enabledView = el<HTMLDivElement>("email-enabled-view");
  const addrEl = el<HTMLElement>("email-address");
  const enableBtn = el<HTMLButtonElement>("email-enable-btn");
  const copyBtn = el<HTMLButtonElement>("email-copy-btn");
  const rotateBtn = el<HTMLButtonElement>("email-rotate-btn");
  const disableBtn = el<HTMLButtonElement>("email-disable-btn");
  const testToggleBtn = el<HTMLButtonElement>("email-test-toggle-btn");
  const testPanel = el<HTMLDivElement>("email-test-panel");
  const testSubject = el<HTMLInputElement>("email-test-subject");
  const testBody = el<HTMLTextAreaElement>("email-test-body");
  const testSendBtn = el<HTMLButtonElement>("email-test-send-btn");
  const feedbackEl = el<HTMLDivElement>("email-feedback");
  const recentWrap = el<HTMLDivElement>("email-recent-wrap");
  const recentList = el<HTMLDivElement>("email-recent-list");

  let activeAddress: string | null = null;
  let loadedOnce = false;

  const setFeedback = (msg: string | null, tone: "ok" | "err" | "info" = "info") => {
    feedbackEl.hidden = !msg;
    feedbackEl.textContent = msg ?? "";
    feedbackEl.dataset.tone = tone;
  };

  const renderEmailState = (data: EmailIngestPayload) => {
    const enabled = Boolean(data.enabled && data.address);
    activeAddress = enabled ? (data.address ?? null) : null;
    statusPill.textContent = enabled ? "Active" : "Off";
    statusPill.dataset.state = enabled ? "on" : "off";
    routingPill.hidden = !enabled || Boolean(data.emailRoutingConfigured);
    disabledView.hidden = enabled;
    enabledView.hidden = !enabled;
    addrEl.textContent = activeAddress ?? "";

    const recent = Array.isArray(data.recent) ? data.recent : [];
    recentWrap.hidden = recent.length === 0;
    recentList.replaceChildren();
    for (const item of recent.slice(0, 6)) {
      const row = document.createElement("div");
      row.className = "ic-email-recent-row";
      row.title = item.detail || item.status;

      const subj = document.createElement("span");
      subj.className = "ic-email-recent-subject";
      subj.textContent = item.subject || "(no subject)";

      const meta = document.createElement("span");
      meta.className = "ic-email-recent-meta";

      const dateSpan = document.createElement("span");
      dateSpan.textContent = formatShortEpoch(item.at);

      const badge = document.createElement("span");
      badge.className = "ic-email-badge";
      badge.dataset.status = item.status;
      badge.textContent =
        item.status === "ingested"
          ? `+${Math.max(1, item.added)}`
          : item.status === "duplicate"
            ? "dup"
            : item.status === "unsupported"
              ? "PDF"
              : item.status;

      meta.appendChild(dateSpan);
      meta.appendChild(badge);
      row.appendChild(subj);
      row.appendChild(meta);
      recentList.appendChild(row);
    }
  };

  const loadEmailState = async () => {
    try {
      const res = await fetch("/api/capture/email");
      const data = (await res.json().catch(() => null)) as EmailIngestPayload | null;
      if (!res.ok || !data) {
        setFeedback(data?.error ?? "Could not load email ingest status.", "err");
        return;
      }
      renderEmailState(data);
    } catch {
      setFeedback("Could not reach server.", "err");
    }
  };

  if (state.signedIn && state.vaultAvailable) {
    toggleBtn.hidden = false;
  }

  const setOpen = (open: boolean) => {
    panel.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open && !loadedOnce) {
      loadedOnce = true;
      void loadEmailState();
    }
  };

  toggleBtn.addEventListener("click", () => setOpen(Boolean(panel.hidden)));
  closeBtn.addEventListener("click", () => setOpen(false));

  enableBtn.addEventListener("click", async () => {
    enableBtn.disabled = true;
    setFeedback(null);
    try {
      const res = await fetch("/api/capture/email", { method: "POST" });
      const data = (await res.json().catch(() => null)) as EmailIngestPayload | null;
      if (!res.ok || !data?.ok) {
        setFeedback(data?.error ?? "Could not enable email ingest.", "err");
      } else {
        renderEmailState(data);
      }
    } catch {
      setFeedback("Could not reach server.", "err");
    } finally {
      enableBtn.disabled = false;
    }
  });

  copyBtn.addEventListener("click", async () => {
    if (!activeAddress) return;
    await navigator.clipboard.writeText(activeAddress);
    flashIconOk(copyBtn);
  });

  rotateBtn.addEventListener("click", async () => {
    rotateBtn.disabled = true;
    setFeedback(null);
    try {
      const res = await fetch("/api/capture/email", { method: "POST" });
      const data = (await res.json().catch(() => null)) as EmailIngestPayload | null;
      if (!res.ok || !data?.ok) {
        setFeedback(data?.error ?? "Could not rotate address.", "err");
      } else {
        renderEmailState(data);
        setFeedback("Address rotated — old address revoked.", "ok");
      }
    } catch {
      setFeedback("Could not reach server.", "err");
    } finally {
      rotateBtn.disabled = false;
    }
  });

  disableBtn.addEventListener("click", async () => {
    disableBtn.disabled = true;
    setFeedback(null);
    try {
      const res = await fetch("/api/capture/email", { method: "DELETE" });
      const data = (await res.json().catch(() => null)) as EmailIngestPayload | null;
      if (!res.ok || !data?.ok) {
        setFeedback(data?.error ?? "Could not disable email ingest.", "err");
      } else {
        testPanel.hidden = true;
        testToggleBtn.setAttribute("aria-expanded", "false");
        renderEmailState(data);
      }
    } catch {
      setFeedback("Could not reach server.", "err");
    } finally {
      disableBtn.disabled = false;
    }
  });

  testToggleBtn.addEventListener("click", () => {
    const nextOpen = testPanel.hidden;
    testPanel.hidden = !nextOpen;
    testToggleBtn.setAttribute("aria-expanded", String(nextOpen));
    if (nextOpen) testBody.focus();
  });

  testSendBtn.addEventListener("click", async () => {
    const bodyText = testBody.value.trim();
    if (!bodyText) {
      setFeedback("Enter note text first.", "err");
      return;
    }
    testSendBtn.disabled = true;
    testSendBtn.textContent = "…";
    setFeedback(null);
    try {
      const res = await fetch("/api/capture/email/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subject: testSubject.value.trim() || "Study Notes",
          body: bodyText,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: string;
        detail?: string;
        error?: string;
        added?: number;
      } | null;
      if (!res.ok || !data) {
        setFeedback(data?.error ?? data?.detail ?? "Test ingest failed.", "err");
      } else if (data.ok) {
        setFeedback(data.detail ?? "Proposed to your .leaf.", "ok");
      } else {
        setFeedback(data.detail ?? "Email skipped.", "err");
      }
      await loadEmailState();
    } catch {
      setFeedback("Could not reach server.", "err");
    } finally {
      testSendBtn.disabled = false;
      testSendBtn.textContent = "Send";
    }
  });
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

  const params = new URLSearchParams(window.location.search);
  const authErr = params.get("auth_error");
  if (authErr) setError(`Sign-in failed (${authErr}).`);

  setupEmailIngestPanel();

  const notesInput = el<HTMLTextAreaElement>("notes-input");
  const sampleBtn = el<HTMLButtonElement>("load-sample-btn");
  const syncSampleVisibility = () => {
    sampleBtn.hidden = notesInput.value.trim().length > 0;
  };
  notesInput.addEventListener("input", syncSampleVisibility);

  // PWA Web Share Target (`/?title=...&text=...&url=...`): pre-fill composer cleanly with zero backend state
  const sharedParts = [params.get("title"), params.get("text"), params.get("url")]
    .map((s) => (s ?? "").trim())
    .filter(Boolean);
  if (sharedParts.length > 0) {
    notesInput.value = sharedParts.join("\n");
    syncSampleVisibility();
    window.history.replaceState({}, "", window.location.pathname);
  }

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

  // File picker + full-page drag & drop + first-class clipboard file paste
  const fileInput = el<HTMLInputElement>("file-input");
  const dropzone = el<HTMLElement>("dropzone");
  fileInput.addEventListener("change", () => {
    const files = fileInput.files ? Array.from(fileInput.files) : [];
    fileInput.value = "";
    if (files.length > 0) void handleFiles(files);
  });

  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    dropzone.dataset.drag = "true";
  });
  window.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dropzone.dataset.drag = "true";
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropzone.dataset.drag = "false";
  });
  window.addEventListener("drop", (e) => {
    const files = extractTransferFiles(e.dataTransfer);
    if (files.length === 0) return;
    e.preventDefault();
    dragDepth = 0;
    dropzone.dataset.drag = "false";
    void handleFiles(files);
  });

  window.addEventListener("paste", (e) => {
    const active = document.activeElement;
    const isEditable =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable);
    const files = extractTransferFiles(e.clipboardData);
    const plain = e.clipboardData?.getData("text/plain") ?? "";
    if (shouldTreatPasteAsFile(files, plain, isEditable)) {
      e.preventDefault();
      void handleFiles(files, { fromPaste: true });
      return;
    }
    if (!isEditable && plain.trim()) {
      e.preventDefault();
      notesInput.value = plain;
      syncSampleVisibility();
      notesInput.focus();
    }
  });

  // Precision toggle
  document.querySelectorAll<HTMLButtonElement>("[data-precision]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.precision = btn.dataset.precision === "chapter" ? "chapter" : "verse";
      syncPrecisionButtons();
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

  // Quiet hidden option: force 100% on-device offline OCR even when signed in
  const offlineOcrToggle = el<HTMLInputElement>("offline-ocr-toggle");
  offlineOcrToggle.checked = state.preferOfflineOcr;
  offlineOcrToggle.addEventListener("change", () => {
    state.preferOfflineOcr = offlineOcrToggle.checked;
    persistStoredBool(OFFLINE_OCR_STORAGE_KEY, state.preferOfflineOcr);
  });

  // Standalone .leaf header toggle (default OFF so captured notes paste cleanly into an existing .leaf)
  const headerToggleBtn = el<HTMLButtonElement>("header-toggle-btn");
  headerToggleBtn.setAttribute("aria-pressed", String(state.includeHeader));
  headerToggleBtn.addEventListener("click", () => {
    state.includeHeader = !state.includeHeader;
    persistStoredBool(HEADER_STORAGE_KEY, state.includeHeader);
    headerToggleBtn.setAttribute("aria-pressed", String(state.includeHeader));
    if (state.rawLeafOverride !== null) {
      const toggled = toggleLeafHeader(state.rawLeafOverride, state.includeHeader, getHeaderBlock());
      applyRawLeafEdit(toggled);
    } else if (state.compiled) {
      syncSumiEditorDisplay(getCompiledLeafText(), null);
    }
  });

  // Direct live `.leaf` editor inside Matte Sumi Ink pane
  const leafEditor = el<HTMLTextAreaElement>("leaf-editor");
  leafEditor.addEventListener("input", () => {
    applyRawLeafEdit(leafEditor.value, { fromEditorInput: true });
  });
  leafEditor.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const start = leafEditor.selectionStart;
      const end = leafEditor.selectionEnd;
      const nextVal = `${leafEditor.value.slice(0, start)}  ${leafEditor.value.slice(end)}`;
      leafEditor.value = nextVal;
      leafEditor.selectionStart = leafEditor.selectionEnd = start + 2;
      applyRawLeafEdit(nextVal, { fromEditorInput: true });
    }
  });

  // Reset manual edits back to the untouched compiled capture
  el<HTMLButtonElement>("reset-leaf-btn").addEventListener("click", async () => {
    if (state.originalSpans.length === 0) return;
    state.spans = state.originalSpans.map((s) => ({ ...s, detectedRefs: [...s.detectedRefs] }));
    state.plan = clonePlan(state.originalPlan);
    state.userEditedSpans = false;
    state.rawLeafOverride = null;
    state.rawValidation = null;
    setError(null);
    await recompileAndRender();
  });

  // Actions
  const copyLeafBtn = el<HTMLButtonElement>("copy-leaf-btn");
  copyLeafBtn.addEventListener("click", async () => {
    const active = getActiveLeafText();
    if (!active) return;
    await navigator.clipboard.writeText(active);
    flashIconOk(copyLeafBtn);
  });

  const copyShareBtn = el<HTMLButtonElement>("copy-share-btn");
  copyShareBtn.addEventListener("click", async () => {
    if (!state.engine) return;
    const share =
      state.rawLeafOverride !== null && state.rawValidation
        ? formatShareTextFromParsed(state.rawValidation.parsed, state.engine) || state.rawLeafOverride
        : state.compiled?.shareText || getActiveLeafText();
    if (!share) return;
    await navigator.clipboard.writeText(share);
    flashIconOk(copyShareBtn);
  });

  el("download-leaf-btn").addEventListener("click", () => {
    const active = getActiveLeafText();
    if (!active) return;
    const blob = new Blob([active], { type: "text/plain; charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "capture"}.leaf`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el("push-vault-btn").addEventListener("click", async () => {
    const frag = getActiveVaultFragment();
    if (!frag) return;
    if (state.rawValidation && state.rawValidation.errors.length > 0) {
      setError("Fix .leaf syntax errors before saving.");
      return;
    }
    const btn = el<HTMLButtonElement>("push-vault-btn");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const res = await fetch("/api/capture/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leafFragment: frag }),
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
