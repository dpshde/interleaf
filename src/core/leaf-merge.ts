/**
 * First-class separate `.leaf` file merge orchestration over the single-source-of-truth
 * Rust WASM engine (`combineDocumentsToSource`).
 *
 * Supports merging any `.leaf` file (primary or separate layer) into any other `.leaf`
 * file — or writing the combined result into a brand-new separate `.leaf` file — with
 * custom tag mode (`none`, `source-tag`, or `custom`), deduplication, canonical/recent/
 * chronological ordering, and optional non-destructive retention of the source file.
 */

import { humanRefLabel } from "./bible";
import { sanitizeLayerFilename } from "./github-sync";
import { parseDocument, sliceSelectedArtifacts } from "./parser";
import { normalizeTag, tagFromFilename, type CombineOptions, type CombineResult, type LeafSourceFile, type OrderMode } from "./workspace";

export const PRIMARY_LEAF_ID = "__primary__";

export type LeafMergeTagMode = "none" | "source-tag" | "custom";

export type SelectableAnnotationKind = "note" | "mark" | "xref" | "read" | "chain" | "rule";

export interface SelectableAnnotation {
  readonly line: number;
  readonly kind: SelectableAnnotationKind;
  readonly refLabel: string;
  readonly refRaw: string;
  readonly summary: string;
  readonly detail: string;
  readonly tags: readonly string[];
  readonly by: string;
  readonly date: string | null;
  readonly style?: string;
  readonly searchText: string;
}

export interface SelectableDocumentSummary {
  readonly title: string | null;
  readonly by: string | null;
  readonly items: readonly SelectableAnnotation[];
  readonly counts: Readonly<Record<SelectableAnnotationKind, number>>;
}

function truncateLine(text: string, maxLen = 160): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine;
}

/**
 * Extracts every individually selectable declaration line (`note`, `mark`, direct `xref`,
 * `read`, `chain`, `rule`) from a `.leaf` source using the single-source Rust WASM parser.
 */
export function listSelectableAnnotations(source: string): SelectableDocumentSummary {
  const doc = parseDocument(source);
  const items: SelectableAnnotation[] = [];
  const counts: Record<SelectableAnnotationKind, number> = {
    note: 0,
    mark: 0,
    xref: 0,
    read: 0,
    chain: 0,
    rule: 0,
  };

  // Multi-target comma xrefs (`-> A, B`) share one source declaration line; group them by line.
  const xrefByLine = new Map<
    number,
    { from: string; targets: string[]; bidir: boolean; rel: string; by: string; date: string | null }
  >();
  const seenLines = new Set<number>();

  for (const a of doc.artifacts) {
    if (a.kind === "xref") {
      if (a.id.startsWith("chain:") || a.id.includes(":chain:")) continue;
      const existing = xrefByLine.get(a.line);
      if (existing) {
        existing.targets.push(a.to);
      } else {
        xrefByLine.set(a.line, {
          from: a.from,
          targets: [a.to],
          bidir: a.bidirectional,
          rel: a.rel,
          by: a.blame.by,
          date: a.blame.date,
        });
      }
      continue;
    }
    if (seenLines.has(a.line)) continue;
    seenLines.add(a.line);

    if (a.kind === "note") {
      const refLabel = humanRefLabel(a.ref);
      const summary = truncateLine(a.text);
      counts.note++;
      items.push({
        line: a.line,
        kind: "note",
        refLabel,
        refRaw: a.ref,
        summary,
        detail: "",
        tags: a.tags,
        by: a.blame.by,
        date: a.blame.date,
        searchText: `${refLabel} ${a.ref} ${a.text} ${a.tags.join(" ")} ${a.blame.by}`.toLowerCase(),
      });
    } else if (a.kind === "mark") {
      const refLabel = humanRefLabel(a.ref);
      const summary = a.quote ? `“${truncateLine(a.quote, 120)}”` : `${a.style} highlight`;
      const detail = a.tr ? `${a.style} · ${a.tr}` : a.style;
      counts.mark++;
      items.push({
        line: a.line,
        kind: "mark",
        refLabel,
        refRaw: a.ref,
        summary,
        detail,
        tags: a.tags,
        by: a.blame.by,
        date: a.blame.date,
        style: a.style,
        searchText: `${refLabel} ${a.ref} ${a.quote ?? ""} ${a.style} ${a.tags.join(" ")} ${a.blame.by}`.toLowerCase(),
      });
    } else if (a.kind === "read") {
      const refLabel = humanRefLabel(a.ref);
      const summary = a.plan ? `Read · ${a.plan}` : "Read";
      const detail = a.tr ? `${a.date} · ${a.tr}` : a.date;
      counts.read++;
      items.push({
        line: a.line,
        kind: "read",
        refLabel,
        refRaw: a.ref,
        summary,
        detail,
        tags: [],
        by: a.blame.by,
        date: a.date,
        searchText: `${refLabel} ${a.ref} read ${a.plan ?? ""} ${a.date} ${a.blame.by}`.toLowerCase(),
      });
    }
  }

  for (const [line, x] of xrefByLine) {
    if (seenLines.has(line)) continue;
    seenLines.add(line);
    const refLabel = humanRefLabel(x.from);
    const arrow = x.bidir ? "↔" : "→";
    const targetLabels = x.targets.map(humanRefLabel).join(", ");
    const summary = `${arrow} ${targetLabels}`;
    counts.xref++;
    items.push({
      line,
      kind: "xref",
      refLabel,
      refRaw: x.from,
      summary,
      detail: x.rel,
      tags: [],
      by: x.by,
      date: x.date,
      searchText: `${refLabel} ${x.from} ${targetLabels} ${x.targets.join(" ")} ${x.rel} ${x.by}`.toLowerCase(),
    });
  }

  for (const c of doc.chains) {
    if (seenLines.has(c.line)) continue;
    seenLines.add(c.line);
    const summary = c.refs.map(humanRefLabel).join(" → ");
    counts.chain++;
    items.push({
      line: c.line,
      kind: "chain",
      refLabel: c.name,
      refRaw: c.refs[0] ?? "",
      summary: truncateLine(summary, 160),
      detail: `${c.refs.length} passages · ${c.rel}`,
      tags: [],
      by: c.blame.by,
      date: c.blame.date,
      searchText: `${c.name} ${summary} ${c.refs.join(" ")} ${c.rel} ${c.blame.by}`.toLowerCase(),
    });
  }

  for (const r of doc.rules) {
    if (seenLines.has(r.line)) continue;
    seenLines.add(r.line);
    const detail = [r.style, ...r.applyTags].filter(Boolean).join(" ");
    counts.rule++;
    items.push({
      line: r.line,
      kind: "rule",
      refLabel: r.name,
      refRaw: "",
      summary: truncateLine(r.whereExpr, 140),
      detail,
      tags: r.tags,
      by: r.blame.by,
      date: r.blame.date,
      searchText: `${r.name} ${r.whereExpr} ${detail} ${r.tags.join(" ")} ${r.blame.by}`.toLowerCase(),
    });
  }

  items.sort((a, b) => a.line - b.line);
  return {
    title: doc.header.title,
    by: doc.header.by,
    items,
    counts,
  };
}

export function actorsDiffer(sourceBy: string | null | undefined, targetBy: string | null | undefined): boolean {
  const s = (sourceBy ?? "").trim().toLowerCase();
  const t = (targetBy ?? "").trim().toLowerCase();
  if (!s || s === "human:reader") return false;
  if (!t) return true;
  return s !== t;
}

export interface LeafLayerRecord {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly enabled: boolean;
  readonly editable?: boolean;
}

export interface LeafFileEntry {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly isPrimary: boolean;
  readonly enabled: boolean;
}

export interface LeafMergeConfig {
  readonly sourceId: string;
  readonly targetId: string;
  readonly tagMode: LeafMergeTagMode;
  readonly customTag: string;
  readonly dedupe: boolean;
  readonly order: OrderMode;
  readonly removeSource: boolean;
  readonly writeAsNewFile: boolean;
  readonly newFileName: string;
  readonly selectedLines?: readonly number[] | null;
}

export interface LeafMergeEngine {
  readonly combineDocumentsToSource: (
    files: readonly LeafSourceFile[],
    options?: CombineOptions,
  ) => CombineResult;
  readonly normalizeTag?: (raw: string) => string | null;
  readonly tagFromFilename?: (filename: string) => string | null;
  readonly sliceSelectedArtifacts?: (
    source: string,
    lines: readonly number[],
    extraTags?: readonly string[],
  ) => string;
}

export interface LeafMergePreview {
  readonly ok: boolean;
  readonly error: string | null;
  readonly sourceName: string;
  readonly targetName: string;
  readonly outputName: string;
  readonly appliedTags: readonly string[];
  readonly combinedSource: string;
  readonly added: number;
  readonly skippedDuplicates: number;
}

export interface LeafMergeOutcome {
  readonly ok: boolean;
  readonly error: string | null;
  readonly nextPrimarySource: string;
  readonly nextLayers: readonly LeafLayerRecord[];
  readonly outputName: string;
  readonly commitSummary: string;
  readonly appliedTags: readonly string[];
  readonly added: number;
  readonly skippedDuplicates: number;
}

export function listAllLeafFiles(
  primaryName: string,
  primarySource: string,
  layers: readonly LeafLayerRecord[],
): LeafFileEntry[] {
  return [
    {
      id: PRIMARY_LEAF_ID,
      name: primaryName,
      source: primarySource,
      isPrimary: true,
      enabled: true,
    },
    ...layers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      source: layer.source,
      isPrimary: false,
      enabled: layer.enabled,
    })),
  ];
}

export function defaultLeafMergeConfig(
  layers: readonly LeafLayerRecord[],
  preferredSourceId?: string,
  preferredTargetId?: string,
): LeafMergeConfig {
  const firstLayer = layers[layers.length - 1] ?? null;
  const sourceId =
    preferredSourceId && (preferredSourceId === PRIMARY_LEAF_ID || layers.some((l) => l.id === preferredSourceId))
      ? preferredSourceId
      : firstLayer?.id ?? PRIMARY_LEAF_ID;

  let targetId =
    preferredTargetId &&
    preferredTargetId !== sourceId &&
    (preferredTargetId === PRIMARY_LEAF_ID || layers.some((l) => l.id === preferredTargetId))
      ? preferredTargetId
      : sourceId === PRIMARY_LEAF_ID
        ? (firstLayer?.id ?? PRIMARY_LEAF_ID)
        : PRIMARY_LEAF_ID;

  if (targetId === sourceId) {
    const other = layers.find((l) => l.id !== sourceId);
    targetId = other ? other.id : PRIMARY_LEAF_ID;
  }

  return {
    sourceId,
    targetId,
    tagMode: "none",
    customTag: "",
    dedupe: true,
    order: "canonical",
    removeSource: false,
    writeAsNewFile: false,
    newFileName: "merged-study.leaf",
    selectedLines: null,
  };
}

export function parseCustomMergeTags(
  raw: string,
  normFn: (value: string) => string | null = normalizeTag,
): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const normalized = normFn(part);
    if (normalized && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

export function resolveMergeTags(
  sourceName: string,
  tagMode: LeafMergeTagMode,
  customTag: string,
  engine?: Pick<LeafMergeEngine, "normalizeTag" | "tagFromFilename">,
): string[] {
  if (tagMode === "none") return [];
  const norm = engine?.normalizeTag ?? normalizeTag;
  const fromFile = engine?.tagFromFilename ?? tagFromFilename;
  if (tagMode === "source-tag") {
    const t = fromFile(sourceName);
    return t ? [t] : [];
  }
  return parseCustomMergeTags(customTag, norm);
}

export function computeLeafMergePreview(
  primaryName: string,
  primarySource: string,
  layers: readonly LeafLayerRecord[],
  config: LeafMergeConfig,
  engine: LeafMergeEngine,
): LeafMergePreview {
  const all = listAllLeafFiles(primaryName, primarySource, layers);
  const src = all.find((f) => f.id === config.sourceId);
  const dst = all.find((f) => f.id === config.targetId);

  if (!src || !dst) {
    return {
      ok: false,
      error: "Select two .leaf files to merge.",
      sourceName: src?.name ?? "",
      targetName: dst?.name ?? "",
      outputName: dst?.name ?? "",
      appliedTags: [],
      combinedSource: "",
      added: 0,
      skippedDuplicates: 0,
    };
  }
  if (src.id === dst.id) {
    return {
      ok: false,
      error: "Choose two different .leaf files to merge.",
      sourceName: src.name,
      targetName: dst.name,
      outputName: dst.name,
      appliedTags: [],
      combinedSource: "",
      added: 0,
      skippedDuplicates: 0,
    };
  }

  const appliedTags = resolveMergeTags(src.name, config.tagMode, config.customTag, engine);
  let preparedSource = src.source;
  if (config.selectedLines !== undefined && config.selectedLines !== null) {
    if (config.selectedLines.length === 0) {
      return {
        ok: false,
        error: "Select at least one annotation to merge.",
        sourceName: src.name,
        targetName: dst.name,
        outputName: config.writeAsNewFile
          ? sanitizeLayerFilename(config.newFileName || "merged-study.leaf")
          : dst.name,
        appliedTags,
        combinedSource: "",
        added: 0,
        skippedDuplicates: 0,
      };
    }
    const sliceFn = engine.sliceSelectedArtifacts ?? sliceSelectedArtifacts;
    preparedSource = sliceFn(src.source, config.selectedLines, appliedTags);
    if (!preparedSource.trim()) {
      return {
        ok: false,
        error: "None of the selected annotations were found in the source file.",
        sourceName: src.name,
        targetName: dst.name,
        outputName: config.writeAsNewFile
          ? sanitizeLayerFilename(config.newFileName || "merged-study.leaf")
          : dst.name,
        appliedTags,
        combinedSource: "",
        added: 0,
        skippedDuplicates: 0,
      };
    }
  } else if (appliedTags.length > 0) {
    preparedSource = engine.combineDocumentsToSource([{ name: src.name, source: src.source }], {
      extraTags: appliedTags,
      dedupe: config.dedupe,
    }).source;
  }

  const combined = engine.combineDocumentsToSource(
    [
      { name: dst.name, source: dst.source },
      { name: src.name, source: preparedSource },
    ],
    {
      dedupe: config.dedupe,
      order: config.order,
    },
  );

  const outputName = config.writeAsNewFile
    ? sanitizeLayerFilename(config.newFileName || "merged-study.leaf")
    : dst.name;

  return {
    ok: true,
    error: null,
    sourceName: src.name,
    targetName: dst.name,
    outputName,
    appliedTags,
    combinedSource: combined.source,
    added: combined.added,
    skippedDuplicates: combined.skippedDuplicates,
  };
}

export function executeLeafMerge(
  primaryName: string,
  primarySource: string,
  layers: readonly LeafLayerRecord[],
  config: LeafMergeConfig,
  engine: LeafMergeEngine,
): LeafMergeOutcome {
  const preview = computeLeafMergePreview(primaryName, primarySource, layers, config, engine);
  if (!preview.ok) {
    return {
      ok: false,
      error: preview.error,
      nextPrimarySource: primarySource,
      nextLayers: layers,
      outputName: preview.outputName,
      commitSummary: "",
      appliedTags: [],
      added: 0,
      skippedDuplicates: 0,
    };
  }

  let nextPrimarySource = primarySource;
  let nextLayers: LeafLayerRecord[] = [...layers];

  if (config.writeAsNewFile) {
    const newName = preview.outputName;
    const newLayer: LeafLayerRecord = {
      id: `layer:${newName}`,
      name: newName,
      source: preview.combinedSource,
      enabled: true,
      editable: true,
    };
    nextLayers = [
      ...nextLayers.filter((l) => sanitizeLayerFilename(l.name) !== newName),
      newLayer,
    ];
  } else if (config.targetId === PRIMARY_LEAF_ID) {
    nextPrimarySource = preview.combinedSource;
  } else {
    nextLayers = nextLayers.map((l) =>
      l.id === config.targetId ? { ...l, source: preview.combinedSource, enabled: true } : l,
    );
  }

  if (config.removeSource && config.sourceId !== PRIMARY_LEAF_ID) {
    nextLayers = nextLayers.filter((l) => l.id !== config.sourceId);
  }

  const tagSuffix =
    preview.appliedTags.length > 0 ? ` (${preview.appliedTags.join(" ")})` : " (no added tags)";
  const commitSummary = config.writeAsNewFile
    ? `Merge ${preview.sourceName} + ${preview.targetName} -> ${preview.outputName}${tagSuffix}`
    : `Merge ${preview.sourceName} into ${preview.outputName}${tagSuffix}`;

  return {
    ok: true,
    error: null,
    nextPrimarySource,
    nextLayers,
    outputName: preview.outputName,
    commitSummary,
    appliedTags: preview.appliedTags,
    added: preview.added,
    skippedDuplicates: preview.skippedDuplicates,
  };
}
