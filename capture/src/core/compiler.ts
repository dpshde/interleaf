import type { InterleafEngine, XrefRel } from "../../../packages/interleaf/index.js";
import {
  extractLeadingDatePrefixIso,
  extractNoteDateIso,
  isStandaloneMetadataDateLine,
} from "./date.js";
import { stripLeadingLeafHeader } from "./leaf-edit.js";
import type {
  CapturePrecision,
  CompiledBlock,
  CompiledCaptureResult,
  CompiledXref,
  CompileOptions,
  FilteredSpanItem,
  FilterReason,
  ProofAudit,
  RouteConfidence,
  SpanRouteDecision,
  VerbatimSpan,
  ZeroProseSpanPlan,
} from "./types.js";
import {
  buildDeterministicFallbackPlan,
  inferXrefRel,
  maskCanonicalRefs,
  sha256Hex,
} from "./verbatim.js";

const VALID_RELS = new Set<XrefRel>([
  "see",
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
]);

const VALID_FILTER_REASONS = new Set<FilterReason>([
  "none",
  "metadata_date_title",
  "non_scripture_clutter",
  "too_broad_no_unique_ref",
  "ambiguous_no_clear_ref",
  "illegible_noise",
]);

const FORBIDDEN_PROSE_KEYS = new Set([
  "text",
  "note",
  "notes",
  "prose",
  "content",
  "quote",
  "phrase",
  "body",
  "summary",
  "transcription",
  "rewrite",
]);

/**
 * Recursively assert that a routing payload contains ZERO prose/text string fields.
 */
export function assertZeroProsePlan(plan: unknown): string[] {
  const violations: string[] = [];
  const walk = (node: unknown, path: string) => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_PROSE_KEYS.has(k.toLowerCase())) {
          violations.push(`Forbidden prose key "${path}.${k}" detected in router output`);
        }
        walk(v, `${path}.${k}`);
      }
    }
  };
  walk(plan, "$");
  return violations;
}

function sanitizeActor(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "").trim();
  if (
    /^(human|ai|source|group|tool):[A-Za-z0-9._-]+$/.test(cleaned) ||
    /^(human|source|group):"(?:[^"\\]|\\.)+"$/.test(cleaned)
  ) {
    return cleaned;
  }
  return fallback;
}

function chapterOfCanonical(canonicalRef: string): string | null {
  const parts = canonicalRef.split(".");
  return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : null;
}

function isSameOrParentScope(childRef: string, candidateRef: string): boolean {
  if (childRef === candidateRef) return true;
  if (childRef.startsWith(`${candidateRef}.`) || candidateRef.startsWith(`${childRef}.`)) return true;
  const chA = chapterOfCanonical(childRef);
  const chB = chapterOfCanonical(candidateRef);
  if (chA && chB && chA === chB) return true;
  const childMatch = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})/.exec(childRef);
  const rangeMatch = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})-(\d{1,3})$/.exec(candidateRef);
  if (childMatch && rangeMatch && childMatch[1] === rangeMatch[1]) {
    const ch = Number.parseInt(childMatch[2], 10);
    return ch >= Number.parseInt(rangeMatch[2], 10) && ch <= Number.parseInt(rangeMatch[3], 10);
  }
  return false;
}

function buildMetaBracket(
  opts: CompileOptions,
  noteDateIso: string,
  verifyDateIso: string,
  rel?: XrefRel,
): string {
  const viaActor = sanitizeActor(opts.aiActor, "tool:capture");
  const humanActor = sanitizeActor(opts.humanActor, "human:reader");
  const parts: string[] = [];
  if (rel && rel !== "see") parts.push(`rel ${rel}`);
  parts.push(`by ${humanActor}`);
  if (opts.mode === "verified") {
    parts.push(`via ${viaActor}`, `verified ${humanActor} ${verifyDateIso}`);
  } else if (opts.mode === "pending") {
    parts.push(`via ${viaActor}`);
  }
  parts.push(`date ${noteDateIso}`);
  return `[${parts.join(", ")}]`;
}

function projectBlocksToPrecision(
  verseBlocks: readonly CompiledBlock[],
  precision: CapturePrecision,
  primaryChapter: string | null,
  engine: InterleafEngine,
): CompiledBlock[] {
  if (precision === "verse") return [...verseBlocks];
  const order: string[] = [];
  const byRef = new Map<
    string,
    {
      noteSpans: VerbatimSpan[];
      xrefs: CompiledXref[];
      confidence: RouteConfidence;
      inferredAnchor: boolean;
    }
  >();

  for (const blk of verseBlocks) {
    const targetRef = chapterOfCanonical(blk.ref) ?? primaryChapter ?? blk.ref;
    let bucket = byRef.get(targetRef);
    if (!bucket) {
      bucket = {
        noteSpans: [],
        xrefs: [],
        confidence: blk.confidence,
        inferredAnchor: blk.inferredAnchor,
      };
      byRef.set(targetRef, bucket);
      order.push(targetRef);
    }
    bucket.noteSpans.push(...blk.noteSpans);
    for (const xr of blk.xrefs) {
      if (xr.toRef !== targetRef && !bucket.xrefs.some((e) => e.toRef === xr.toRef && e.rel === xr.rel)) {
        bucket.xrefs.push(xr);
      }
    }
    if (blk.inferredAnchor) bucket.inferredAnchor = true;
  }

  return order.map((ref) => {
    const b = byRef.get(ref)!;
    return {
      ref,
      label: engine.humanRefLabel(ref),
      noteSpans: b.noteSpans,
      xrefs: b.xrefs,
      marks: [],
      confidence: b.confidence,
      inferredAnchor: b.inferredAnchor,
    };
  });
}

function formatBlocksAsLeafFragment(
  blocks: readonly CompiledBlock[],
  opts: CompileOptions,
  defaultNoteDateIso: string,
  verifyDateIso: string,
  spanDateById: ReadonlyMap<number, string>,
): string {
  const tagPart =
    opts.tag === null || opts.tag === ""
      ? ""
      : ` ${opts.tag?.startsWith("#") ? opts.tag : `#${opts.tag ?? "capture"}`}`;

  const chunks: string[] = [];
  for (const blk of blocks) {
    if (blk.noteSpans.length === 0 && blk.xrefs.length === 0) continue;
    const lines: string[] = [`@${blk.ref}`];
    if (blk.noteSpans.length > 0) {
      // Group note spans by their resolved date (single `note:` in the 99% single-date case;
      // separate `note:` entries if a multi-day notebook annotates the same ref on different dates).
      // Emit `note:` directly above paired `xref ->` statements so preserved paraphrases stay paired above their xref.
      const dateOrder: string[] = [];
      const byDate = new Map<string, VerbatimSpan[]>();
      for (const sp of blk.noteSpans) {
        const d = spanDateById.get(sp.id) ?? defaultNoteDateIso;
        let list = byDate.get(d);
        if (!list) {
          list = [];
          byDate.set(d, list);
          dateOrder.push(d);
        }
        list.push(sp);
      }
      for (const d of dateOrder) {
        const noteMeta = buildMetaBracket(opts, d, verifyDateIso);
        lines.push(`  note:${tagPart} ${noteMeta}`);
        for (const sp of byDate.get(d)!) {
          // Verbatim untouched span bytes — never modified!
          lines.push(`    ${sp.rawText}`);
        }
      }
    }
    for (const xr of blk.xrefs) {
      const xrDate = xr.dateIso ?? spanDateById.get(xr.spanId) ?? defaultNoteDateIso;
      lines.push(`  xref -> ${xr.toRef} ${buildMetaBracket(opts, xrDate, verifyDateIso, xr.rel)}`);
    }
    chunks.push(lines.join("\n"));
  }
  return chunks.length > 0 ? `${chunks.join("\n\n")}\n` : "";
}

/**
 * Extract every indented `note:` body line from a formatted `.leaf` document
 * so we can cryptographically verify SHA-256 byte identity after `engine.format()`.
 */
export function extractNoteBodyLines(leafSource: string): string[] {
  const out: string[] = [];
  let inNote = false;
  let noteIndent = 0;
  for (const rawLine of leafSource.replace(/\r\n/g, "\n").split("\n")) {
    if (!rawLine.trim()) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const trimmed = rawLine.trimStart();
    if (inNote) {
      if (indent > noteIndent) {
        out.push(
          rawLine.startsWith(" ".repeat(noteIndent + 2))
            ? rawLine.slice(noteIndent + 2)
            : trimmed,
        );
        continue;
      }
      inNote = false;
    }
    if (trimmed.startsWith("note:")) {
      inNote = true;
      noteIndent = indent;
    }
  }
  return out;
}

export function formatShareText(blocks: readonly CompiledBlock[]): string {
  const nonEmpty = blocks.filter((b) => b.noteSpans.length > 0 || b.xrefs.length > 0);
  if (nonEmpty.length === 0) return "";
  return nonEmpty
    .map((blk) => {
      const parts = [blk.label];
      if (blk.noteSpans.length > 0) {
        parts.push(blk.noteSpans.map((s) => s.rawText).join("\n"));
      }
      if (blk.xrefs.length > 0) {
        parts.push(`Cross-references: ${blk.xrefs.map((x) => x.toRef).join(", ")}`);
      }
      return parts.join("\n");
    })
    .join("\n\n");
}

/**
 * Deterministically compile immutable `VerbatimSpan[]` + zero-prose `ZeroProseSpanPlan`
 * into a verified Interleaf `.leaf` fragment + standalone `.leaf` document + cryptographic `ProofAudit`.
 */
export async function compileAndVerifyCapture(
  spans: readonly VerbatimSpan[],
  rawPlan: ZeroProseSpanPlan | null,
  engine: InterleafEngine,
  options: CompileOptions,
): Promise<CompiledCaptureResult> {
  const captureDateIso =
    options.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(options.dateIso)
      ? options.dateIso
      : new Date().toISOString().slice(0, 10);
  const precision: CapturePrecision = options.precision === "chapter" ? "chapter" : "verse";

  // 1. Zero-prose structural gate
  const zeroProseViolations = rawPlan ? assertZeroProsePlan(rawPlan) : [];
  let fallbackUsed = false;
  let plan: ZeroProseSpanPlan;
  if (!rawPlan || zeroProseViolations.length > 0) {
    fallbackUsed = true;
    plan = buildDeterministicFallbackPlan(spans, engine, options.chapterHint, options.bsbVerses ?? []);
  } else {
    plan = rawPlan;
  }

  // 1b. Deterministically extract note date(s) from header/metadata spans (never mid-prose historical dates)
  // with filename/title fallback, while keeping `captureDateIso` for fallback and `verified` stamps.
  const maskRefs = (t: string) => maskCanonicalRefs(t, engine);
  const detectedSpanDates = new Map<number, string>();
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    const decision = plan[`s${sp.id}`];
    if (!decision) continue;
    let found: string | null = null;
    if (decision.kind === "header") {
      found = extractNoteDateIso(sp.rawText, {
        referenceDateIso: captureDateIso,
        maskRefs,
        allowYearlessSlash: true,
      });
    } else if (decision.kind === "filter") {
      const isDateMeta =
        decision.filter_reason === "metadata_date_title" ||
        isStandaloneMetadataDateLine(sp.rawText, { referenceDateIso: captureDateIso, maskRefs });
      if (isDateMeta) {
        found = extractNoteDateIso(sp.rawText, {
          referenceDateIso: captureDateIso,
          maskRefs,
          allowYearlessSlash: true,
          allowYearlessHyphen: /^\d{1,2}-\d{1,2}$/.test(sp.rawText.trim()),
        });
      }
    } else if (i === 0 && decision.kind === "note") {
      found = extractLeadingDatePrefixIso(sp.rawText, {
        referenceDateIso: captureDateIso,
        maskRefs,
      });
    }
    if (found) detectedSpanDates.set(sp.id, found);
  }

  const orderedDetectedDates = Array.from(detectedSpanDates.values());
  const titleDateIso =
    orderedDetectedDates.length === 0 && options.title
      ? extractNoteDateIso(options.title, {
          referenceDateIso: captureDateIso,
          maskRefs,
          allowYearlessSlash: true,
          allowYearlessHyphen: true,
          allowCompactYmd: true,
        })
      : null;

  const detectedNoteDate =
    orderedDetectedDates.length > 0
      ? orderedDetectedDates[orderedDetectedDates.length - 1]
      : titleDateIso;
  const headerDateIso = detectedNoteDate ?? captureDateIso;

  const spanDateById = new Map<number, string>();
  let activeNoteDate =
    orderedDetectedDates.length > 0 ? orderedDetectedDates[0] : headerDateIso;
  for (const sp of spans) {
    const explicit = detectedSpanDates.get(sp.id);
    if (explicit) activeNoteDate = explicit;
    spanDateById.set(sp.id, activeNoteDate);
  }

  // 2. Partition every span 0..N-1 cleanly into headers / notes / xrefs / filtered
  const order: string[] = [];
  const byRef = new Map<
    string,
    {
      noteSpans: VerbatimSpan[];
      xrefs: CompiledXref[];
      confidence: RouteConfidence;
      inferredAnchor: boolean;
    }
  >();
  const headerSpanIds: number[] = [];
  const filtered: FilteredSpanItem[] = [];
  const invalidRefsRejected: string[] = [];
  let keptNoteCount = 0;
  let keptXrefCount = 0;

  // Track explicitly written refs on page so we know when a ref was inferred vs explicitly written
  const explicitPageRefs = new Set<string>();
  for (const sp of spans) {
    for (const r of sp.detectedRefs) explicitPageRefs.add(r);
  }
  const hintParsed = options.chapterHint ? engine.parseRef(options.chapterHint.trim()) : null;
  if (hintParsed) explicitPageRefs.add(hintParsed.canonical);

  const ensureBucket = (
    canonicalRef: string,
    confidence: RouteConfidence,
    inferredAnchor: boolean,
  ) => {
    let b = byRef.get(canonicalRef);
    if (!b) {
      b = { noteSpans: [], xrefs: [], confidence, inferredAnchor };
      byRef.set(canonicalRef, b);
      order.push(canonicalRef);
    }
    return b;
  };

  const upsertXref = (
    xrefs: CompiledXref[],
    candidate: CompiledXref,
  ) => {
    const existingIdx = xrefs.findIndex((x) => x.toRef === candidate.toRef);
    if (existingIdx === -1) {
      xrefs.push(candidate);
      return;
    }
    const existing = xrefs[existingIdx];
    // Upgrade a generic `see` xref to a more specific relation (`alludes`, `contrasts`, `quotes`, etc.)
    if (existing.rel === "see" && candidate.rel !== "see") {
      xrefs[existingIdx] = candidate;
    } else if (existing.rel !== candidate.rel && candidate.rel !== "see") {
      if (!xrefs.some((x) => x.toRef === candidate.toRef && x.rel === candidate.rel)) {
        xrefs.push(candidate);
      }
    }
  };

  let lastActiveRef: string | null = hintParsed?.canonical ?? null;

  for (const sp of spans) {
    const decision: SpanRouteDecision | undefined = plan[`s${sp.id}`];
    if (!decision || typeof decision !== "object") {
      filtered.push({ span: sp, reason: "ambiguous_no_clear_ref" });
      continue;
    }

    const kind = decision.kind;
    let rawRef = typeof decision.ref === "string" ? decision.ref.trim() : "";
    const rawToRef = typeof decision.to_ref === "string" ? decision.to_ref.trim() : "";
    let rel: XrefRel = VALID_RELS.has(decision.rel) ? decision.rel : "see";
    if (rel === "see") {
      const inferredRel = inferXrefRel(sp.rawText);
      if (inferredRel !== "see") rel = inferredRel;
    }
    const confidence: RouteConfidence =
      decision.confidence === "high" || decision.confidence === "medium" || decision.confidence === "low"
        ? decision.confidence
        : "medium";
    const filterReason: FilterReason = VALID_FILTER_REASONS.has(decision.filter_reason)
      ? decision.filter_reason
      : "ambiguous_no_clear_ref";

    // Defensive recovery: if an AI router emits `kind: "xref"` with `to_ref` set but omits `ref`,
    // anchor the cross-reference to the active verse/passage directly above it.
    if (kind === "xref" && !rawRef && rawToRef && lastActiveRef) {
      rawRef = lastActiveRef;
    }

    if (kind === "filter" || !rawRef) {
      filtered.push({
        span: sp,
        reason: filterReason === "none" ? "ambiguous_no_clear_ref" : filterReason,
      });
      continue;
    }

    const parsedRef = engine.parseRef(rawRef);
    if (!parsedRef) {
      invalidRefsRejected.push(rawRef);
      filtered.push({ span: sp, reason: "ambiguous_no_clear_ref" });
      continue;
    }

    const canonicalRef = parsedRef.canonical;
    const refChap = chapterOfCanonical(canonicalRef);
    const isInferred =
      !explicitPageRefs.has(canonicalRef) && !(refChap && explicitPageRefs.has(refChap));

    if (kind === "header") {
      lastActiveRef = canonicalRef;
      headerSpanIds.push(sp.id);
      continue;
    }

    if (kind === "xref") {
      const parsedTo = rawToRef ? engine.parseRef(rawToRef) : null;
      if (!parsedTo) {
        if (rawToRef) invalidRefsRejected.push(rawToRef);
        filtered.push({ span: sp, reason: "ambiguous_no_clear_ref" });
        continue;
      }
      const bucket = ensureBucket(canonicalRef, confidence, isInferred);
      // Defensive guard: a self-referencing "xref" (quoting the active verse itself) is a verbatim note!
      if (parsedTo.canonical === canonicalRef) {
        bucket.noteSpans.push(sp);
        keptNoteCount++;
        lastActiveRef = canonicalRef;
        continue;
      }
      // Collect primary target + any additional explicit refs on the same `cf.` line (e.g. `cf. Rom 5:1, Gal 2:16`)
      const targetRefs = [parsedTo.canonical];
      for (const extra of sp.detectedRefs) {
        const covered = targetRefs.some((t) => isSameOrParentScope(t, extra));
        if (!isSameOrParentScope(canonicalRef, extra) && !covered) {
          targetRefs.push(extra);
        }
      }
      for (const targetRef of targetRefs) {
        upsertXref(bucket.xrefs, {
          spanId: sp.id,
          toRef: targetRef,
          rel,
          rawText: sp.rawText,
          dateIso: spanDateById.get(sp.id) ?? headerDateIso,
        });
      }
      keptXrefCount++;
      continue;
    }

    // kind === "note"
    lastActiveRef = canonicalRef;
    const bucket = ensureBucket(canonicalRef, confidence, isInferred);
    bucket.noteSpans.push(sp);
    keptNoteCount++;

    // Optional companion cross-ref(s) mentioned inside a substantive reflection sentence
    const companionTargets: string[] = [];
    if (rawToRef) {
      const parsedTo = engine.parseRef(rawToRef);
      if (parsedTo && !isSameOrParentScope(canonicalRef, parsedTo.canonical)) {
        companionTargets.push(parsedTo.canonical);
      } else if (!parsedTo) {
        invalidRefsRejected.push(rawToRef);
      }
    }
    for (const extra of sp.detectedRefs) {
      const alreadyCovered = companionTargets.some((t) => isSameOrParentScope(t, extra));
      if (!isSameOrParentScope(canonicalRef, extra) && !alreadyCovered) {
        companionTargets.push(extra);
      }
    }
    for (const targetRef of companionTargets) {
      upsertXref(bucket.xrefs, {
        spanId: sp.id,
        toRef: targetRef,
        rel,
        rawText: sp.rawText,
        dateIso: spanDateById.get(sp.id) ?? headerDateIso,
      });
    }
  }

  const verseBlocks: CompiledBlock[] = order.map((ref) => {
    const b = byRef.get(ref)!;
    return {
      ref,
      label: engine.humanRefLabel(ref),
      noteSpans: b.noteSpans,
      xrefs: b.xrefs,
      marks: [],
      confidence: b.confidence,
      inferredAnchor: b.inferredAnchor,
    };
  });

  const primaryChapter =
    (hintParsed ? chapterOfCanonical(hintParsed.canonical) : null) ??
    verseBlocks.map((b) => chapterOfCanonical(b.ref)).find((c): c is string => Boolean(c)) ??
    null;

  const blocks = projectBlocksToPrecision(verseBlocks, precision, primaryChapter, engine);

  // 3. Emit canonical `.leaf` fragment and standalone headered `.leaf` document
  const leafFragment = formatBlocksAsLeafFragment(
    blocks,
    options,
    headerDateIso,
    captureDateIso,
    spanDateById,
  );
  const headerAuthor = sanitizeActor(options.humanActor, "human:reader");
  const titleSafe = (options.title ?? "Captured Study Notes").replace(/"/g, "'");
  const rawDoc = [
    `title "${titleSafe}"`,
    "v11n eng",
    `by ${headerAuthor}`,
    `date ${headerDateIso}`,
    ...(leafFragment ? ["", leafFragment.trimEnd()] : []),
    "",
  ].join("\n");

  // 4. Verify via Interleaf's official Rust WASM engine: parse diagnostics + fmt idempotence + SHA-256 byte identity
  const parsedDoc = engine.parse(rawDoc);
  const diagnostics = parsedDoc.diagnostics.map((d) => `${d.code} (L${d.line}): ${d.message}`);
  const leafCheckPassed = parsedDoc.diagnostics.length === 0;

  const formatted1 = engine.format(rawDoc);
  const formatted2 = engine.format(formatted1);
  const fmtIdempotent = formatted1 === formatted2;
  const formattedFragment = leafFragment ? stripLeadingLeafHeader(formatted1) : "";

  // Cryptographic 0-byte mutation proof on EVERY emitted note line post-format
  const expectedDigests = blocks.flatMap((b) => b.noteSpans.map((s) => s.sha256)).sort();
  const emittedLines = extractNoteBodyLines(formatted1);
  const actualDigests = (await Promise.all(emittedLines.map((ln) => sha256Hex(ln)))).sort();
  const byteIdentityVerified =
    expectedDigests.length === actualDigests.length &&
    expectedDigests.every((hex, idx) => hex === actualDigests[idx]);

  const accountedSpans = keptNoteCount + keptXrefCount + headerSpanIds.length + filtered.length;
  const spanConservationVerified = accountedSpans === spans.length;

  const proof: ProofAudit = {
    passed:
      zeroProseViolations.length === 0 &&
      byteIdentityVerified &&
      spanConservationVerified &&
      leafCheckPassed &&
      fmtIdempotent,
    zeroProseViolations,
    byteIdentityVerified,
    spanConservationVerified,
    leafCheckPassed,
    fmtIdempotent,
    diagnostics,
    totalSpans: spans.length,
    keptNoteSpans: keptNoteCount,
    keptXrefSpans: keptXrefCount,
    headerSpans: headerSpanIds.length,
    filteredSpans: filtered.length,
    invalidRefsRejected,
  };

  return {
    chapter: primaryChapter,
    precision,
    dateIso: headerDateIso,
    detectedNoteDate,
    blocks,
    verseBlocks,
    filtered,
    headerSpanIds,
    leafFragment: formattedFragment,
    leafDocument: formatted1,
    shareText: formatShareText(blocks),
    proof,
    fallbackUsed,
  };
}
