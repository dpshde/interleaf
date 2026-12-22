import type { InterleafEngine } from "../../packages/interleaf/index.js";
import {
  extractBsbChapterTargets,
  formatBsbPassageContext,
  loadBsbVersesForTargets,
} from "../src/core/bsb-grounding.js";
import { compileAndVerifyCapture } from "../src/core/compiler.js";
import type {
  BsbVerse,
  CapturePrecision,
  CompiledCaptureResult,
  SourceModality,
  VerbatimSpan,
  ZeroProseSpanPlan,
} from "../src/core/types.js";
import { createVerbatimSpans } from "../src/core/verbatim.js";
import {
  FALLBACK_ROUTER_MODEL,
  runZeroProseRouter,
  ZERO_PROSE_ROUTER_MODEL,
} from "./ai-router.js";
import type { CaptureEnv } from "./auth.js";

export const MAX_SPANS_PER_REQUEST = 80;
export const MAX_TOTAL_CHARS = 36_000;

export interface CapturePipelineInput {
  readonly lines: readonly string[];
  readonly extras?: readonly { page?: number; paragraph?: number }[];
  readonly sourceKind: SourceModality;
  readonly chapterHint: string | null;
  readonly precision: CapturePrecision;
  readonly humanActor: string;
  readonly tag: string | null;
  readonly title: string;
  readonly dateIso?: string;
  readonly fallbackAiActor?: string;
  readonly compileAllModes?: boolean;
}

export interface CapturePipelineOutput {
  readonly spans: readonly VerbatimSpan[];
  readonly plan: ZeroProseSpanPlan | null;
  readonly routerModel: string;
  readonly aiError?: string;
  readonly bsbGrounded: boolean;
  readonly pending: CompiledCaptureResult;
  readonly verified?: CompiledCaptureResult;
  readonly human?: CompiledCaptureResult;
}

/**
 * Single shared Capture conversion pipeline used identically by `/api/capture/route`,
 * `/api/capture/transcribe`, and inbound `email()` auto-ingest:
 *   spans -> CC0 BSB grounding -> Zero-Prose Router -> SHA-256 0-byte-mutation proof compiler.
 */
export async function routeAndCompileCapture(
  input: CapturePipelineInput,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<CapturePipelineOutput> {
  const spans = await createVerbatimSpans(input.lines, input.sourceKind, engine, input.extras);
  const targets = extractBsbChapterTargets(spans, engine, input.chapterHint);
  const bsbVerses: BsbVerse[] =
    env.VAULT && targets.length > 0
      ? await loadBsbVersesForTargets(targets, (url) => env.VAULT!.fetch(new Request(url)))
      : [];
  const passageContext = formatBsbPassageContext(bsbVerses);

  const routed = env.AI
    ? await runZeroProseRouter(env.AI, spans, engine, {
        chapterHint: input.chapterHint,
        precision: input.precision,
        sourceLabel: input.sourceKind,
        passageContext,
      })
    : { plan: null };

  const aiActor =
    routed.plan !== null
      ? routed.model === FALLBACK_ROUTER_MODEL
        ? "ai:cf-mistral-small-3.1"
        : "ai:cf-gemma-4-26b"
      : (input.fallbackAiActor ?? "ai:cf-gemma-4-26b");

  const baseOpts = {
    dateIso: input.dateIso ?? new Date().toISOString().slice(0, 10),
    precision: input.precision,
    chapterHint: input.chapterHint,
    humanActor: input.humanActor,
    aiActor,
    tag: input.tag,
    title: input.title,
    bsbVerses,
  };

  const pending = await compileAndVerifyCapture(spans, routed.plan, engine, { ...baseOpts, mode: "pending" });
  const verified = input.compileAllModes
    ? await compileAndVerifyCapture(spans, routed.plan, engine, { ...baseOpts, mode: "verified" })
    : undefined;
  const human = input.compileAllModes
    ? await compileAndVerifyCapture(spans, routed.plan, engine, { ...baseOpts, mode: "human" })
    : undefined;

  return {
    spans,
    plan: routed.plan,
    routerModel: routed.model ?? ZERO_PROSE_ROUTER_MODEL,
    aiError: routed.error,
    bsbGrounded: bsbVerses.length > 0,
    pending,
    verified,
    human,
  };
}
