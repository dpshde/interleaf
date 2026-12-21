/**
 * First-class separate `.leaf` file merge orchestration over the single-source-of-truth
 * Rust WASM engine (`combineDocumentsToSource`).
 *
 * Supports merging any `.leaf` file (primary or separate layer) into any other `.leaf`
 * file — or writing the combined result into a brand-new separate `.leaf` file — with
 * custom tag mode (`none`, `source-tag`, or `custom`), deduplication, canonical/recent/
 * chronological ordering, and optional non-destructive retention of the source file.
 */

import { sanitizeLayerFilename } from "./github-sync";
import { normalizeTag, tagFromFilename, type CombineOptions, type CombineResult, type LeafSourceFile, type OrderMode } from "./workspace";

export const PRIMARY_LEAF_ID = "__primary__";

export type LeafMergeTagMode = "none" | "source-tag" | "custom";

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
}

export interface LeafMergeEngine {
  readonly combineDocumentsToSource: (
    files: readonly LeafSourceFile[],
    options?: CombineOptions,
  ) => CombineResult;
  readonly normalizeTag?: (raw: string) => string | null;
  readonly tagFromFilename?: (filename: string) => string | null;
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
  const preparedSource =
    appliedTags.length > 0
      ? engine.combineDocumentsToSource([{ name: src.name, source: src.source }], {
          extraTags: appliedTags,
          dedupe: config.dedupe,
        }).source
      : src.source;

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
