import type { Diagnostic, InterleafEngine, ParsedDocument } from "../../../packages/interleaf/index.js";

const HEADER_DIRECTIVE_RE = /^(?:title|v11n|by|date)\s+\S/i;

/** Return true if `source` starts with `.leaf` file-header directives (`title`, `v11n`, `by`, `date`). */
export function hasLeadingLeafHeader(source: string): boolean {
  for (const rawLine of source.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    return HEADER_DIRECTIVE_RE.test(trimmed);
  }
  return false;
}

/**
 * Strip leading `.leaf` file-header directives (`title`, `v11n`, `by`, `date`) and the blank
 * separator line following them so captured artifacts can paste straight into an existing `.leaf`.
 */
export function stripLeadingLeafHeader(source: string): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  let sawHeader = false;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      idx++;
      continue;
    }
    if (HEADER_DIRECTIVE_RE.test(trimmed)) {
      sawHeader = true;
      idx++;
      continue;
    }
    break;
  }
  if (!sawHeader) return source.replace(/\r\n/g, "\n").trimStart();
  const rest = lines.slice(idx).join("\n").trimEnd();
  return rest ? `${rest}\n` : "";
}

/** Build a canonical standalone `.leaf` header block (`title`, `v11n`, `by`, `date`). */
export function buildLeafHeaderBlock(opts: {
  readonly title?: string;
  readonly actor?: string;
  readonly dateIso: string;
}): string {
  const titleSafe = (opts.title ?? "Captured Study Notes").trim().replace(/"/g, "'") || "Captured Study Notes";
  const actorRaw = (opts.actor ?? "human:reader").trim();
  const actorSafe = /^(human|ai|source|group|tool):[A-Za-z0-9._-]+$/.test(actorRaw)
    ? actorRaw
    : "human:reader";
  const dateSafe = /^\d{4}-\d{2}-\d{2}$/.test(opts.dateIso)
    ? opts.dateIso
    : new Date().toISOString().slice(0, 10);
  return [`title "${titleSafe}"`, "v11n eng", `by ${actorSafe}`, `date ${dateSafe}`].join("\n");
}

/**
 * Toggle the standalone `.leaf` header ON or OFF without discarding manual edits made to `@REF` blocks.
 */
export function toggleLeafHeader(
  source: string,
  includeHeader: boolean,
  headerBlock: string,
): string {
  if (!includeHeader) {
    return stripLeadingLeafHeader(source);
  }
  const normalized = source.replace(/\r\n/g, "\n");
  if (hasLeadingLeafHeader(normalized)) return normalized;
  const body = normalized.trim();
  const cleanHeader = headerBlock.trimEnd();
  return body ? `${cleanHeader}\n\n${body}\n` : `${cleanHeader}\n`;
}

export interface EditableLeafValidation {
  readonly parsed: ParsedDocument;
  readonly errors: readonly Diagnostic[];
  readonly fragmentForVault: string;
  readonly hasHeader: boolean;
}

/**
 * Validate arbitrary user-edited `.leaf` text (with or without a standalone header) via
 * single-source `interleaf-core` WASM, returning normalized line numbers and a clean
 * headerless fragment ready for `POST /api/capture/push`.
 */
export function validateEditableLeaf(
  source: string,
  engine: InterleafEngine,
  fallbackActor = "human:reader",
): EditableLeafValidation {
  const normalized = source.replace(/\r\n/g, "\n");
  const hasHeader = hasLeadingLeafHeader(normalized);
  const actorSafe = /^(human|ai|source|group|tool):[A-Za-z0-9._-]+$/.test(fallbackActor.trim())
    ? fallbackActor.trim()
    : "human:reader";

  const prefixLines = hasHeader ? 0 : 3;
  const probe = hasHeader ? normalized : `v11n eng\nby ${actorSafe}\n\n${normalized}`;
  const rawParsed = engine.parse(probe);

  const shiftLine = (ln: number) => Math.max(1, ln - prefixLines);
  const parsed: ParsedDocument =
    prefixLines === 0
      ? rawParsed
      : {
          ...rawParsed,
          diagnostics: rawParsed.diagnostics.map((d) => ({ ...d, line: shiftLine(d.line) })),
          artifacts: rawParsed.artifacts.map((a) => ({
            ...a,
            line: shiftLine(a.line),
            endLine: shiftLine(a.endLine),
          })),
          chains: rawParsed.chains.map((c) => ({
            ...c,
            line: shiftLine(c.line),
            endLine: shiftLine(c.endLine),
          })),
          rules: rawParsed.rules.map((r) => ({
            ...r,
            line: shiftLine(r.line),
            endLine: shiftLine(r.endLine),
          })),
        };

  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  const fragmentForVault = stripLeadingLeafHeader(normalized).trim();
  return { parsed, errors, fragmentForVault, hasHeader };
}

/**
 * Apply a single-source `interleaf-core` line mutation (`updateNoteLines` or `deleteLines`)
 * to either a standalone `.leaf` document or a headerless `.leaf` fragment.
 */
export function applyLeafMutationPreservingHeader(
  source: string,
  fallbackActor: string,
  mutate: (probeSource: string, lineOffset: number) => string,
): string {
  const normalized = source.replace(/\r\n/g, "\n");
  const hasHeader = hasLeadingLeafHeader(normalized);
  if (hasHeader) {
    return mutate(normalized, 0);
  }
  const actorSafe = /^(human|ai|source|group|tool):[A-Za-z0-9._-]+$/.test(fallbackActor.trim())
    ? fallbackActor.trim()
    : "human:reader";
  const prefix = `v11n eng\nby ${actorSafe}\n\n`;
  const mutated = mutate(`${prefix}${normalized}`, 3);
  return stripLeadingLeafHeader(mutated);
}

/** Build clean plain-text share copy from a parsed (possibly edited) `.leaf` document. */
export function formatShareTextFromParsed(parsed: ParsedDocument, engine: InterleafEngine): string {
  const order: string[] = [];
  const groups = new Map<string, { notes: string[]; xrefs: string[] }>();

  const ensure = (ref: string) => {
    let g = groups.get(ref);
    if (!g) {
      g = { notes: [], xrefs: [] };
      groups.set(ref, g);
      order.push(ref);
    }
    return g;
  };

  for (const art of parsed.artifacts) {
    if (art.kind === "note") {
      const g = ensure(art.ref);
      const body = art.text.trim();
      if (body) g.notes.push(body);
    } else if (art.kind === "xref") {
      const g = ensure(art.from);
      if (!g.xrefs.includes(art.to)) g.xrefs.push(art.to);
    }
  }

  return order
    .map((ref) => {
      const g = groups.get(ref)!;
      const parts = [engine.humanRefLabel(ref)];
      if (g.notes.length > 0) parts.push(g.notes.join("\n"));
      if (g.xrefs.length > 0) parts.push(`Cross-references: ${g.xrefs.join(", ")}`);
      return parts.join("\n");
    })
    .join("\n\n");
}
