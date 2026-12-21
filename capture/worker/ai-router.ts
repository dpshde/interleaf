import type { InterleafEngine, XrefRel } from "../../packages/interleaf/index.js";
import type {
  CapturePrecision,
  FilterReason,
  RouteKind,
  SpanRouteDecision,
  VerbatimSpan,
  ZeroProseSpanPlan,
} from "../src/core/types.js";
import {
  buildBiblicalWhisperPrompt,
  buildZeroProseRoutingPrompt,
} from "../src/core/zero-prose-schema.js";

export const WHISPER_STT_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const ZERO_PROSE_ROUTER_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const FALLBACK_ROUTER_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

/** Chunked Uint8Array -> base64 encoder safe for multi-megabyte recordings. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function runWhisperTranscribe(
  ai: Ai,
  audioBytes: Uint8Array,
  chapterHint?: string | null,
): Promise<string> {
  const result = (await ai.run(WHISPER_STT_MODEL as keyof AiModels, {
    audio: bytesToBase64(audioBytes),
    task: "transcribe",
    language: "en",
    vad_filter: true,
    condition_on_previous_text: false,
    initial_prompt: buildBiblicalWhisperPrompt(chapterHint),
  } as never)) as { text?: string } | null;

  return typeof result?.text === "string" ? result.text.trim() : "";
}

const KIND_MAP: Record<string, RouteKind> = {
  n: "note",
  note: "note",
  x: "xref",
  xref: "xref",
  h: "header",
  header: "header",
  f: "filter",
  filter: "filter",
};

const FILTER_MAP: Record<string, FilterReason> = {
  "": "none",
  none: "none",
  m: "metadata_date_title",
  metadata_date_title: "metadata_date_title",
  c: "non_scripture_clutter",
  non_scripture_clutter: "non_scripture_clutter",
  b: "too_broad_no_unique_ref",
  too_broad_no_unique_ref: "too_broad_no_unique_ref",
  a: "ambiguous_no_clear_ref",
  ambiguous_no_clear_ref: "ambiguous_no_clear_ref",
  i: "illegible_noise",
  illegible_noise: "illegible_noise",
};

const VALID_REL_SET = new Set<XrefRel>(["see", "quotes", "alludes", "fulfills", "parallel", "contrasts"]);
const COMPACT_REF_RE = /^[1-4]?[A-Z]{2,3}(?:\.\d{1,3}(?:-\d{1,3}|\.\d{1,3}(?:-(?:\d{1,3}\.)?\d{1,3})?)?)?$/;

/**
 * Normalize either compact zero-prose tuples (`{"s": [[id, kind, ref, ...], ...]}`)
 * or legacy span-keyed objects (`{"s0": {kind, ref, ...}}`) into `ZeroProseSpanPlan`.
 * Strictly rejects prose strings: `ref`/`to_ref` only accept canonical USFM token shapes.
 */
function normalizeParsedPlan(parsed: unknown): ZeroProseSpanPlan | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  if (Array.isArray(obj.s)) {
    const out: Record<string, SpanRouteDecision> = {};
    for (const row of obj.s) {
      if (!Array.isArray(row) || row.length < 3) continue;
      const id = typeof row[0] === "number" ? row[0] : Number.parseInt(String(row[0]), 10);
      if (!Number.isInteger(id) || id < 0) continue;
      const kind = KIND_MAP[String(row[1] ?? "").toLowerCase()];
      if (!kind) continue;

      if (kind === "filter") {
        // Supports both 3-tuple `[id,"f","m"]` and 6-tuple `[id,"f","","","see","m"]`
        const rawCode = row.length >= 6 ? String(row[5] ?? "") : String(row[2] ?? "");
        const reason = FILTER_MAP[rawCode.trim().toLowerCase()] ?? "ambiguous_no_clear_ref";
        out[`s${id}`] = {
          kind: "filter",
          ref: "",
          to_ref: "",
          rel: "see",
          confidence: "high",
          filter_reason: reason === "none" ? "ambiguous_no_clear_ref" : reason,
        };
        continue;
      }

      const rawRef = String(row[2] ?? "").trim().toUpperCase();
      const rawToRef = row.length >= 4 ? String(row[3] ?? "").trim().toUpperCase() : "";
      const rawRel = (row.length >= 5 ? String(row[4] ?? "see") : "see").trim().toLowerCase() as XrefRel;
      const safeRef = COMPACT_REF_RE.test(rawRef) ? rawRef : "";
      const safeToRef = COMPACT_REF_RE.test(rawToRef) ? rawToRef : "";
      const rel: XrefRel = VALID_REL_SET.has(rawRel) ? rawRel : "see";

      out[`s${id}`] = {
        kind,
        ref: safeRef,
        to_ref: safeToRef,
        rel,
        confidence: "high",
        filter_reason: "none",
      };
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  return obj as ZeroProseSpanPlan;
}

export function extractZeroProsePlan(raw: unknown): ZeroProseSpanPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  let candidate: unknown = null;
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as { message?: { content?: unknown } } | undefined;
    candidate = first?.message?.content ?? null;
  } else if (obj.response !== undefined) {
    candidate = obj.response;
  } else if (obj.result && typeof obj.result === "object") {
    const res = obj.result as Record<string, unknown>;
    if (Array.isArray(res.choices) && res.choices.length > 0) {
      const first = res.choices[0] as { message?: { content?: unknown } } | undefined;
      candidate = first?.message?.content ?? null;
    } else if (res.response !== undefined) {
      candidate = res.response;
    }
  }

  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    return normalizeParsedPlan(candidate);
  }
  if (typeof candidate !== "string") return null;

  const cleaned = candidate
    .trim()
    .replace(/^[\s\S]*<\/think>\s*/i, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return normalizeParsedPlan(parsed);
  } catch {
    return null;
  }
}

export interface ZeroProseRouterResult {
  readonly plan: ZeroProseSpanPlan | null;
  readonly model?: string;
  readonly error?: string;
}

export interface VisionOcrPageInput {
  readonly page: number;
  readonly dataUrl: string;
}

export interface VisionOcrResult {
  readonly text: string;
  readonly lines: readonly string[];
  readonly linePages: readonly number[];
}

function extractAssistantText(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const obj = raw as Record<string, unknown>;
  let content: unknown = null;
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as { message?: { content?: unknown } } | undefined;
    content = first?.message?.content ?? null;
  } else if (typeof obj.response === "string") {
    content = obj.response;
  } else if (obj.result && typeof obj.result === "object") {
    const res = obj.result as Record<string, unknown>;
    if (Array.isArray(res.choices) && res.choices.length > 0) {
      const first = res.choices[0] as { message?: { content?: unknown } } | undefined;
      content = first?.message?.content ?? null;
    } else if (typeof res.response === "string") {
      content = res.response;
    }
  }
  if (typeof content !== "string") return "";
  return content
    .trim()
    .replace(/^[\s\S]*<\/think>\s*/i, "")
    .replace(/^```(?:text|markdown|md)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * Stage 1 strict literal handwriting OCR via Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`).
 * Runs pages concurrently (up to 4 in parallel per wave) for ~3.5-4.5s wall time on 3-page notes,
 * preserving exact page numbers natively without fragile page-marker parsing.
 */
export async function runVisionHandwritingOcr(
  ai: Ai,
  pages: readonly VisionOcrPageInput[],
): Promise<VisionOcrResult> {
  if (pages.length === 0) return { text: "", lines: [], linePages: [] };

  const CONCURRENCY = 4;
  const pageInstructions = [
    "Perform strict literal OCR transcription of this handwritten notebook page.",
    "RULES:",
    "- Transcribe every visible handwritten line/thought verbatim in reading order.",
    "- Join wrapped visual lines that clearly belong to the same sentence onto one line, while keeping headings, dates, bullet items (`- ...`), and distinct paragraphs on separate lines (use a blank line between distinct sections).",
    "- Preserve exact wording, spelling, punctuation, capitalization, symbols (like ≠, +, ->, ?), and bullet dashes (`- `).",
    "- NEVER rephrase, summarize, fix grammar, or invent words.",
    "- Ignore tiny UI link icons or blank margins.",
    "Output ONLY the plain transcribed text (no commentary or markdown fences).",
  ].join("\n");

  const perPageTexts: Array<{ page: number; text: string }> = [];

  for (let start = 0; start < pages.length; start += CONCURRENCY) {
    const wave = pages.slice(start, start + CONCURRENCY);
    const waveResults = await Promise.all(
      wave.map(async (p) => {
        const raw = await ai.run(ZERO_PROSE_ROUTER_MODEL as keyof AiModels, {
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: pageInstructions },
                { type: "image_url", image_url: { url: p.dataUrl } },
              ],
            },
          ],
          temperature: 0,
          max_completion_tokens: 768,
          chat_template_kwargs: { enable_thinking: false },
        } as never);
        return { page: p.page, text: extractAssistantText(raw) };
      }),
    );
    perPageTexts.push(...waveResults);
  }

  const allParagraphs: string[] = [];
  const allLines: string[] = [];
  const allLinePages: number[] = [];

  for (const item of perPageTexts) {
    if (!item.text) continue;
    const cleanBlocks: string[] = [];
    let currentPage = item.page;
    for (const rawLine of item.text.replace(/\r\n/g, "\n").split("\n")) {
      const trimmed = rawLine.trim();
      const pageMarker = /^-{2,}\s*PAGE\s+(\d+)\s*-{2,}$/i.exec(trimmed);
      if (pageMarker) {
        currentPage = Number.parseInt(pageMarker[1], 10);
        continue;
      }
      if (!trimmed) {
        if (cleanBlocks.length > 0 && cleanBlocks[cleanBlocks.length - 1] !== "") {
          cleanBlocks.push("");
        }
        continue;
      }
      cleanBlocks.push(trimmed);
      allLines.push(trimmed);
      allLinePages.push(currentPage);
    }
    const joined = cleanBlocks.join("\n").trim();
    if (joined) allParagraphs.push(joined);
  }

  return {
    text: allParagraphs.join("\n\n").trim(),
    lines: allLines,
    linePages: allLinePages,
  };
}

function isRateOrCapacityError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /\b429\b|rate\s*limit|too\s+many\s+requests|capacity|overloaded|temporarily\s+unavailable/i.test(msg);
}

export async function runZeroProseRouter(
  ai: Ai,
  spans: readonly VerbatimSpan[],
  _engine: InterleafEngine,
  options: {
    chapterHint?: string | null;
    precision?: CapturePrecision;
    sourceLabel?: string;
    passageContext?: string;
  } = {},
): Promise<ZeroProseRouterResult> {
  if (spans.length === 0) return { plan: null };
  const prompt = buildZeroProseRoutingPrompt(spans, options);
  const maxOut = Math.min(1024, Math.max(256, spans.length * 32));

  try {
    const raw = await ai.run(ZERO_PROSE_ROUTER_MODEL as keyof AiModels, {
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_completion_tokens: maxOut,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: "json_object" },
    } as never);
    const plan = extractZeroProsePlan(raw);
    if (!plan) {
      console.error("[interleaf-capture] Workers AI returned unparseable zero-prose plan");
      return { plan: null, error: "AI returned an unparseable routing response." };
    }
    return { plan, model: ZERO_PROSE_ROUTER_MODEL };
  } catch (err) {
    // Burst resilience: if Gemma 4 26B hits CF's 20 RPM partner ceiling, fail over to native 300 RPM Mistral Small 3.1.
    if (isRateOrCapacityError(err)) {
      try {
        const fbRaw = await ai.run(FALLBACK_ROUTER_MODEL as keyof AiModels, {
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
          max_tokens: maxOut,
          response_format: { type: "json_object" },
        } as never);
        const fbPlan = extractZeroProsePlan(fbRaw);
        if (fbPlan) {
          return { plan: fbPlan, model: FALLBACK_ROUTER_MODEL };
        }
      } catch (fbErr) {
        console.error("[interleaf-capture] Fallback router also failed", fbErr);
      }
    }
    const message = err instanceof Error ? err.message.slice(0, 160) : "AI router request failed.";
    console.error("[interleaf-capture] Workers AI zero-prose router failed; falling back deterministically", err);
    return { plan: null, error: message };
  }
}
