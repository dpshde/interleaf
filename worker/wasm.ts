/**
 * Zero-dependency Rust WASM engine runner for Cloudflare Workers, workerd,
 * SQLite Durable Objects, and Bun/Node tests.
 *
 * Uses the exact same `interleaf_wasm.wasm` binary compiled from `crates/interleaf-core`
 * and `crates/interleaf-import` that runs in the browser — one engine everywhere.
 */

// @ts-ignore — Cloudflare Workers / workerd bundles `.wasm` as a WebAssembly.Module
import rawWasmImport from "../src/core/interleaf_wasm.wasm";

interface WorkerWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  last_result_len(): number;
  wasm_parse_document(ptr: number, len: number): number;
  wasm_format_document(ptr: number, len: number): number;
  wasm_canonicalize_document(ptr: number, len: number): number;
  wasm_has_semantic_leaf_changes(ptr: number, len: number): number;
  wasm_describe_leaf_commit(ptr: number, len: number): number;
  wasm_serialize_document(ptr: number, len: number): number;
  wasm_merge_leaf_for_sync(ptr: number, len: number): number;
  wasm_evaluate_query(ptr: number, len: number): number;
  wasm_export_markdown(ptr: number, len: number): number;
  wasm_import_to_leaf(ptr: number, len: number): number;
  wasm_human_ref_label(ptr: number, len: number): number;
  wasm_expand_ref(ptr: number, len: number): number;
  wasm_normalize_tag(ptr: number, len: number): number;
  wasm_apply_mutation(ptr: number, len: number): number;
  wasm_validate_proposal(ptr: number, len: number): number;
}

type WorkerWasmFn =
  | "wasm_parse_document"
  | "wasm_format_document"
  | "wasm_canonicalize_document"
  | "wasm_has_semantic_leaf_changes"
  | "wasm_describe_leaf_commit"
  | "wasm_serialize_document"
  | "wasm_merge_leaf_for_sync"
  | "wasm_evaluate_query"
  | "wasm_export_markdown"
  | "wasm_import_to_leaf"
  | "wasm_human_ref_label"
  | "wasm_expand_ref"
  | "wasm_normalize_tag"
  | "wasm_apply_mutation"
  | "wasm_validate_proposal";

const enc = new TextEncoder();
const dec = new TextDecoder();
let cachedExports: WorkerWasmExports | null = null;

function getWorkerWasmExports(): WorkerWasmExports {
  if (cachedExports) return cachedExports;

  if (rawWasmImport instanceof WebAssembly.Module) {
    const inst = new WebAssembly.Instance(rawWasmImport, {});
    cachedExports = inst.exports as unknown as WorkerWasmExports;
    return cachedExports;
  }

  // Fallback for Node / Bun test harnesses importing worker modules directly
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const req = (globalThis as { require?: (id: string) => unknown }).require;
  const fsMod = (proc?.getBuiltinModule?.("node:fs") ?? req?.("node:fs")) as
    | { readFileSync: (p: URL | string) => Uint8Array<ArrayBuffer> }
    | undefined;
  if (fsMod) {
    const wasmUrl = new URL("../src/core/interleaf_wasm.wasm", import.meta.url);
    const bytes = fsMod.readFileSync(wasmUrl);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    cachedExports = inst.exports as unknown as WorkerWasmExports;
    return cachedExports;
  }

  throw new Error("Unable to instantiate interleaf_wasm.wasm in Worker runtime.");
}

export function setWorkerWasmInstanceForTest(mod: WebAssembly.Module): void {
  const inst = new WebAssembly.Instance(mod, {});
  cachedExports = inst.exports as unknown as WorkerWasmExports;
}

function callWorkerWasm(fn: WorkerWasmFn, input: string): string {
  const ex = getWorkerWasmExports();
  const inBytes = enc.encode(input);
  const inPtr = inBytes.length > 0 ? ex.alloc(inBytes.length) : 0;
  if (inBytes.length > 0) {
    new Uint8Array(ex.memory.buffer, inPtr, inBytes.length).set(inBytes);
  }
  const outPtr = ex[fn](inPtr, inBytes.length);
  const outLen = ex.last_result_len();
  if (inBytes.length > 0) {
    ex.dealloc(inPtr, inBytes.length);
  }
  if (outPtr === 0 || outLen === 0) return "";
  const outCopy = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
  ex.dealloc(outPtr, outLen);
  return dec.decode(outCopy);
}

export interface WorkerBlame {
  readonly by: string;
  readonly actorKind?: string;
  readonly actorId?: string;
  readonly via?: string | null;
  readonly status: string;
  readonly verifiedBy: string | null;
  readonly verifiedDate?: string | null;
  readonly date?: string | null;
  readonly extraMeta?: readonly string[];
}

export interface WorkerParsedDoc {
  readonly header: {
    readonly title: string | null;
    readonly v11n: string;
    readonly by: string | null;
    readonly date: string | null;
  };
  readonly artifacts: readonly WorkerArtifact[];
  readonly chains: readonly {
    readonly name: string;
    readonly refs: readonly string[];
    readonly rel: string;
    readonly blame: WorkerBlame;
  }[];
  readonly rules: readonly {
    readonly name: string;
    readonly whereExpr: string;
    readonly style: string | null;
    readonly tags?: readonly string[];
    readonly applyTags: readonly string[];
    readonly blame: WorkerBlame;
  }[];
  readonly diagnostics: readonly {
    readonly line: number;
    readonly severity: "error" | "warning";
    readonly code: string;
    readonly message: string;
  }[];
}

export type WorkerArtifact =
  | {
      readonly kind: "mark";
      readonly id: string;
      readonly ref: string;
      readonly style: string;
      readonly quote: string | null;
      readonly tr: string | null;
      readonly tags: readonly string[];
      readonly blame: WorkerBlame;
    }
  | {
      readonly kind: "xref";
      readonly id: string;
      readonly from: string;
      readonly to: string;
      readonly bidirectional: boolean;
      readonly rel: string;
      readonly blame: WorkerBlame;
    }
  | {
      readonly kind: "note";
      readonly id: string;
      readonly ref: string;
      readonly text: string;
      readonly tags: readonly string[];
      readonly blame: WorkerBlame;
    }
  | {
      readonly kind: "read";
      readonly id: string;
      readonly ref: string;
      readonly date: string;
      readonly plan: string | null;
      readonly tr: string | null;
      readonly blame: WorkerBlame;
    };

export interface WorkerMergeResult {
  readonly merged: string;
  readonly changed: boolean;
  readonly strategy: string;
  readonly stats: {
    readonly keptLocal: number;
    readonly keptRemote: number;
    readonly respectedDeletions: number;
  };
}

export function parseDocumentWasm(source: string): WorkerParsedDoc {
  return JSON.parse(callWorkerWasm("wasm_parse_document", source)) as WorkerParsedDoc;
}

export function formatDocumentWasm(source: string): string {
  return callWorkerWasm("wasm_format_document", source);
}

export function canonicalizeDocumentWasm(source: string): string {
  return callWorkerWasm("wasm_canonicalize_document", source);
}

export function hasSemanticLeafChangesWasm(before: string, after: string): boolean {
  if (before === after) return false;
  return callWorkerWasm("wasm_has_semantic_leaf_changes", JSON.stringify({ before, after })) === "1";
}

export interface WorkerLeafCommitCounts {
  readonly header: number;
  readonly readsAdded: number;
  readonly readsRemoved: number;
  readonly marksAdded: number;
  readonly marksUpdated: number;
  readonly marksRemoved: number;
  readonly notesAdded: number;
  readonly notesUpdated: number;
  readonly notesRemoved: number;
  readonly xrefsAdded: number;
  readonly xrefsRemoved: number;
  readonly chainsAdded: number;
  readonly chainsUpdated: number;
  readonly chainsRemoved: number;
  readonly rulesAdded: number;
  readonly rulesUpdated: number;
  readonly rulesRemoved: number;
}

export interface WorkerLeafCommitDescription {
  readonly subject: string;
  readonly body: readonly string[];
  readonly message: string;
  readonly hasChanges: boolean;
  readonly isInitial: boolean;
  readonly totalChanges: number;
  readonly headerChanges: readonly {
    readonly field: "title" | "by" | "v11n" | "date";
    readonly before: string;
    readonly after: string;
  }[];
  readonly counts: WorkerLeafCommitCounts;
}

export function describeLeafCommitWasm(
  before: string | null,
  after: string,
  path = "study.leaf",
): WorkerLeafCommitDescription {
  return JSON.parse(
    callWorkerWasm("wasm_describe_leaf_commit", JSON.stringify({ before, after, path })),
  ) as WorkerLeafCommitDescription;
}

export function serializeDocumentWasm(doc: {
  title: string | null;
  v11n: string;
  by: string;
  date: string | null;
  artifacts: readonly WorkerArtifact[];
  chains: WorkerParsedDoc["chains"];
  rules: WorkerParsedDoc["rules"];
}): string {
  return callWorkerWasm("wasm_serialize_document", JSON.stringify(doc));
}

export function mergeLeafForSyncWasm(
  localSource: string,
  remoteSource: string,
  baseSource: string | null,
): WorkerMergeResult {
  return JSON.parse(
    callWorkerWasm(
      "wasm_merge_leaf_for_sync",
      JSON.stringify({ localSource, remoteSource, baseSource }),
    ),
  ) as WorkerMergeResult;
}

export function evaluateQueryWasm(source: string, query: string): unknown {
  return JSON.parse(callWorkerWasm("wasm_evaluate_query", JSON.stringify({ source, query })));
}

export function exportMarkdownWasm(source: string, wikilinks = false): string {
  return callWorkerWasm(
    "wasm_export_markdown",
    JSON.stringify({
      source,
      options: { wikilinks, includeRules: true, includeFrontmatter: true },
    }),
  );
}

export interface WorkerImportResult {
  readonly format: string;
  readonly source: string;
  readonly importedMarks: number;
  readonly importedNotes: number;
  readonly importedXrefs: number;
  readonly importedReads: number;
  readonly skipped: number;
  readonly warnings: readonly string[];
}

export function importToLeafWasm(
  content: string,
  options: {
    format?: string;
    filename?: string;
    by?: string;
    title?: string;
    defaultStyle?: string;
    defaultTr?: string;
    extraTags?: readonly string[];
  } = {},
): WorkerImportResult {
  return JSON.parse(
    callWorkerWasm("wasm_import_to_leaf", JSON.stringify({ content, options })),
  ) as WorkerImportResult;
}

export function humanRefLabelWasm(ref: string): string {
  const s = ref.trim();
  if (!s) return "";
  try {
    return callWorkerWasm("wasm_human_ref_label", s) || s;
  } catch {
    return s;
  }
}

export function expandRefWasm(ref: string): string[] {
  const s = ref.trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(callWorkerWasm("wasm_expand_ref", s));
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

export function normalizeTagWasm(raw: string): string | null {
  const out = callWorkerWasm("wasm_normalize_tag", raw);
  return out || null;
}

export function sanitizeAuthorSlugWasm(raw: string): string {
  return callWorkerWasm("wasm_apply_mutation", JSON.stringify({ op: "sanitizeAuthorSlug", raw }));
}

export function formatActorWasm(actor: string): string {
  return callWorkerWasm("wasm_apply_mutation", JSON.stringify({ op: "formatActor", actor }));
}

export interface WorkerStructuredOpsResult {
  readonly source: string;
  readonly changed: boolean;
  readonly libraryName: string;
  readonly error: string | null;
}

export function applyStructuredOpsWasm(
  source: string,
  ops: readonly unknown[],
  ctx: { actor: string; todayIso: string },
): WorkerStructuredOpsResult {
  return JSON.parse(
    callWorkerWasm(
      "wasm_apply_mutation",
      JSON.stringify({
        op: "applyStructuredOps",
        source,
        actor: ctx.actor,
        todayIso: ctx.todayIso,
        ops,
      }),
    ),
  ) as WorkerStructuredOpsResult;
}

export interface WorkerShareSliceResult {
  readonly ok: boolean;
  readonly leafSource: string;
  readonly title: string;
  readonly author: string;
  readonly artifactCount: number;
  readonly chainCount: number;
  readonly ruleCount: number;
  readonly passageCount: number;
  readonly bookCount: number;
  readonly error: string | null;
}

export function sliceLeafForShareWasm(
  source: string,
  options: {
    scopeKind: "full" | "chapter" | "book" | "query";
    scopeRef?: string;
    titleOverride?: string | null;
    allowEmpty?: boolean;
  },
): WorkerShareSliceResult {
  return JSON.parse(
    callWorkerWasm(
      "wasm_apply_mutation",
      JSON.stringify({
        op: "sliceForShare",
        source,
        scopeKind: options.scopeKind,
        scopeRef: options.scopeRef ?? "",
        titleOverride: options.titleOverride ?? null,
        allowEmpty: options.allowEmpty ?? false,
      }),
    ),
  ) as WorkerShareSliceResult;
}

export interface WorkerProposalValidation {
  readonly ok: boolean;
  readonly kind: "ok" | "validation_error" | "strict_meta" | "forbidden_actor";
  readonly error: string | null;
  readonly diagnostics: WorkerParsedDoc["diagnostics"];
}

export function validateProposalWasm(source: string): WorkerProposalValidation {
  return JSON.parse(callWorkerWasm("wasm_validate_proposal", source)) as WorkerProposalValidation;
}
