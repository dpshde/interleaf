/**
 * Zero-dependency standalone Interleaf (.leaf) WASM client for Node, Bun, Deno,
 * browsers, Obsidian/VS Code extensions, and Cloudflare Workers.
 *
 * Wraps `interleaf_wasm.wasm` (compiled from `crates/interleaf-core` and
 * `crates/interleaf-import`) as the single source of truth for parsing,
 * formatting, canonicalization, canon/v11n references, Part II queries & rules,
 * 2-way document mutations, 3-way sync merges, IntelliSense, and importers/exporters.
 */

import {
  tokenizeLeafLine,
  tokenizeLeafNoteBodyLine,
  tokenizeLeafScript,
} from "./highlight.js";

export { tokenizeLeafLine, tokenizeLeafNoteBodyLine, tokenizeLeafScript };

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBytes(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

async function instantiateWasm(input) {
  if (input instanceof WebAssembly.Instance) {
    return input;
  }
  if (input instanceof WebAssembly.Module) {
    return new WebAssembly.Instance(input, {});
  }
  const rawBytes = toBytes(input);
  if (rawBytes) {
    const { instance } = await WebAssembly.instantiate(rawBytes, {});
    return instance;
  }
  if (typeof Response !== "undefined" && input instanceof Response) {
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        const { instance } = await WebAssembly.instantiateStreaming(input.clone(), {});
        return instance;
      } catch {
        // Fall through to arrayBuffer instantiation when MIME header is absent
      }
    }
    const { instance } = await WebAssembly.instantiate(await input.arrayBuffer(), {});
    return instance;
  }
  let url;
  if (input instanceof URL) {
    url = input;
  } else {
    const base = typeof import.meta?.url === "string" && import.meta.url ? import.meta.url : null;
    try {
      url = base ? new URL(String(input), base) : new URL(String(input));
    } catch {
      throw new Error(
        `Cannot resolve default interleaf_wasm.wasm URL (import.meta.url is unavailable in bundled CommonJS). Pass the WASM bytes or a file/URL explicitly, e.g. loadInterleaf(await readFile(path)) or createInterleafSync(wasmModule).`,
      );
    }
  }
  if (url.protocol === "file:") {
    const fsSpecifier = "node:" + "fs/promises";
    const fs = await import(/* @vite-ignore */ fsSpecifier);
    const bytes = await fs.readFile(url);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return instance;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch interleaf_wasm.wasm (${res.status})`);
  return instantiateWasm(res);
}

function serializeCorpusInput(tsvOrVerses) {
  if (typeof tsvOrVerses === "string") return tsvOrVerses;
  if (!Array.isArray(tsvOrVerses)) return "";
  const clean = (s) => String(s ?? "").replace(/[\t\r\n]+/g, " ");
  const lines = [];
  for (const v of tsvOrVerses) {
    if (!v || !v.ref) continue;
    const primary = v.text ?? v.bsb ?? "";
    const kjv = v.kjv ?? "";
    const strongs = Array.isArray(v.strongs) ? v.strongs.join(",") : String(v.strongs ?? "");
    const entities = Array.isArray(v.entities) ? v.entities.join("|") : String(v.entities ?? "");
    lines.push(`${clean(v.ref)}\t${clean(primary)}\t${clean(kjv)}\t${clean(strongs)}\t${clean(entities)}`);
  }
  return lines.join("\n");
}

function buildEngine(instance) {
  const ex = instance.exports;
  let cachedBooks = null;
  let cachedEngCounts = null;

  function callBytes(fnName, inBytes) {
    const bytes = ArrayBuffer.isView(inBytes)
      ? new Uint8Array(inBytes.buffer, inBytes.byteOffset, inBytes.byteLength)
      : enc.encode(String(inBytes ?? ""));
    const inPtr = bytes.length > 0 ? ex.alloc(bytes.length) : 0;
    if (bytes.length > 0) {
      new Uint8Array(ex.memory.buffer, inPtr, bytes.length).set(bytes);
    }
    const outPtr = ex[fnName](inPtr, bytes.length);
    const outLen = ex.last_result_len();
    if (bytes.length > 0) ex.dealloc(inPtr, bytes.length);
    if (outPtr === 0 || outLen === 0) return "";
    try {
      return dec.decode(new Uint8Array(ex.memory.buffer, outPtr, outLen));
    } finally {
      ex.dealloc(outPtr, outLen);
    }
  }

  function call(fnName, input = "") {
    return callBytes(fnName, enc.encode(input));
  }

  function docRequest(sourceOrFilesOrDoc, extra = {}) {
    if (typeof sourceOrFilesOrDoc === "string") {
      return { source: sourceOrFilesOrDoc, ...extra };
    }
    if (Array.isArray(sourceOrFilesOrDoc)) {
      return { files: sourceOrFilesOrDoc, ...extra };
    }
    if (sourceOrFilesOrDoc && typeof sourceOrFilesOrDoc === "object") {
      return { doc: sourceOrFilesOrDoc, ...extra };
    }
    return { source: "", ...extra };
  }

  function engVerseCounts() {
    if (!cachedEngCounts) {
      cachedEngCounts = JSON.parse(call("wasm_eng_verse_counts", ""));
    }
    return cachedEngCounts;
  }

  return Object.freeze({
    // --- Documents, formatting, canonicalization, merge & semantic diffs ---
    parse(source) {
      return JSON.parse(call("wasm_parse_document", String(source ?? "")));
    },
    mergeDocuments(files) {
      return JSON.parse(call("wasm_merge_documents", JSON.stringify(files ?? [])));
    },
    format(source) {
      return call("wasm_format_document", String(source ?? ""));
    },
    canonicalize(source) {
      return call("wasm_canonicalize_document", String(source ?? ""));
    },
    safeCanonicalize(source) {
      return call("wasm_safe_canonicalize_document", String(source ?? ""));
    },
    serialize(doc) {
      return call("wasm_serialize_document", JSON.stringify(doc ?? {}));
    },
    order(source, mode = "recent") {
      return call("wasm_order_document", JSON.stringify({ source: String(source ?? ""), mode }));
    },
    combine(files, options = {}) {
      return JSON.parse(call("wasm_combine_documents", JSON.stringify({ files: files ?? [], options })));
    },
    mergeForSync(localSource, remoteSource, baseSource = null) {
      return JSON.parse(
        call(
          "wasm_merge_leaf_for_sync",
          JSON.stringify({
            localSource: String(localSource ?? ""),
            remoteSource: String(remoteSource ?? ""),
            baseSource: baseSource === null || baseSource === undefined ? null : String(baseSource),
          }),
        ),
      );
    },
    hasSemanticChanges(before, after) {
      return (
        call(
          "wasm_has_semantic_leaf_changes",
          JSON.stringify({ before: String(before ?? ""), after: String(after ?? "") }),
        ) === "1"
      );
    },
    prepareSemanticDiffPair(before, after) {
      return JSON.parse(
        call(
          "wasm_prepare_semantic_leaf_diff_pair",
          JSON.stringify({ before: String(before ?? ""), after: String(after ?? "") }),
        ),
      );
    },
    describeCommit(before, after, path = "study.leaf") {
      return JSON.parse(
        call(
          "wasm_describe_leaf_commit",
          JSON.stringify({
            before: before === null || before === undefined ? null : String(before),
            after: String(after ?? ""),
            path: String(path ?? "study.leaf"),
          }),
        ),
      );
    },
    resolveCommitMessage(before, after, options = {}) {
      return call(
        "wasm_resolve_commit_message",
        JSON.stringify({
          before: before === null || before === undefined ? null : String(before),
          after: String(after ?? ""),
          message: options.message ?? null,
          path: options.path ?? "study.leaf",
          includeBody: Boolean(options.includeBody),
        }),
      );
    },

    // --- Canon & References (v11n: eng, 85 books) ---
    booksCatalog() {
      if (!cachedBooks) {
        cachedBooks = JSON.parse(call("wasm_books_catalog", ""));
      }
      return cachedBooks;
    },
    engVerseCounts,
    engMaxVerse(book, chapter) {
      const counts = engVerseCounts()[String(book ?? "").toUpperCase()];
      if (!counts || chapter < 1 || chapter > counts.length) return null;
      return counts[chapter - 1] ?? null;
    },
    parseRef(raw) {
      const out = call("wasm_parse_ref", String(raw ?? ""));
      return out === "null" || !out ? null : JSON.parse(out);
    },
    expandRef(ref) {
      const out = call("wasm_expand_ref", String(ref ?? ""));
      return out ? JSON.parse(out) : [];
    },
    refInScope(ref, scope) {
      return call("wasm_ref_in_scope", JSON.stringify({ ref: String(ref ?? ""), scope: String(scope ?? "") })) === "1";
    },
    humanRefLabel(ref) {
      return call("wasm_human_ref_label", String(ref ?? ""));
    },
    compareRefs(a, b) {
      const n = Number(call("wasm_compare_canonical_ref", JSON.stringify({ a: String(a ?? ""), b: String(b ?? "") })));
      return n < 0 ? -1 : n > 0 ? 1 : 0;
    },
    buildVerseRange(anchor, focus) {
      return JSON.parse(
        call("wasm_build_verse_range", JSON.stringify({ anchor: String(anchor ?? ""), focus: String(focus ?? "") })),
      );
    },

    // --- Part II Queries & Declarative Rules ---
    validateWhere(expr) {
      const err = call("wasm_validate_where", String(expr ?? ""));
      return err ? err : null;
    },
    liftQuery(raw) {
      const out = call("wasm_lift_query", String(raw ?? ""));
      return out ? out : null;
    },
    parseQueryParts(raw) {
      return JSON.parse(call("wasm_parse_query_parts", String(raw ?? "")));
    },
    guideQuery(request) {
      const payload = typeof request === "string" ? { query: request } : (request ?? {});
      return JSON.parse(call("wasm_guide_query", JSON.stringify(payload)));
    },
    loadCorpus(tsvOrVerses) {
      const tsv = serializeCorpusInput(tsvOrVerses);
      return Number(call("wasm_load_corpus", tsv)) || 0;
    },
    loadSearchPack(jsonOrBytes) {
      const rawBytes = typeof jsonOrBytes === "string" ? enc.encode(jsonOrBytes) : toBytes(jsonOrBytes);
      if (!rawBytes) {
        throw new TypeError("loadSearchPack expects a JSON string, ArrayBuffer, or ArrayBufferView");
      }
      const out = callBytes("wasm_load_search_pack", rawBytes);
      return out ? JSON.parse(out) : { ok: false, error: "empty wasm response" };
    },
    loadExtractPack(jsonOrBytes) {
      const rawBytes = typeof jsonOrBytes === "string" ? enc.encode(jsonOrBytes) : toBytes(jsonOrBytes);
      if (!rawBytes) {
        throw new TypeError("loadExtractPack expects a JSON string, ArrayBuffer, or ArrayBufferView");
      }
      const out = callBytes("wasm_load_extract_pack", rawBytes);
      return out ? JSON.parse(out) : { ok: false, error: "empty wasm response" };
    },
    extractSpans(text) {
      const out = call("wasm_extract_spans", String(text ?? ""));
      return out ? JSON.parse(out) : { ok: false, error: "empty wasm response", wordCount: 0, spans: [] };
    },
    planCapture(request) {
      const out = call("wasm_plan_capture", JSON.stringify(request ?? {}));
      return out ? JSON.parse(out) : { ok: false, upgradedCount: 0, xrefCount: 0, plan: {} };
    },
    searchScripture(query, options = {}) {
      const out = call(
        "wasm_search_scripture",
        JSON.stringify({
          query: String(query ?? ""),
          activeTranslation: options.activeTranslation ?? "BSB",
          limit: typeof options.limit === "number" ? options.limit : 10,
          ignoreBookHint: Boolean(options.ignoreBookHint),
        }),
      );
      return out
        ? JSON.parse(out)
        : { ok: false, packLoaded: false, bareBook: false, bookHint: null, chapterHint: null, snapped: [], results: [] };
    },
    convertDraftBlocks(source, options = {}) {
      const src = String(source ?? "");
      const payload = {
        source: src,
        activeTranslation: options.activeTranslation ?? "BSB",
        today: options.today ?? "",
        hint: options.hint ?? "",
        keepProse: Boolean(options.keepProse),
      };
      if (options.headerSource) {
        payload.headerSource = String(options.headerSource);
      }
      if (typeof options.targetLine === "number" && options.targetLine > 0) {
        payload.targetLine = Math.floor(options.targetLine);
      }
      if (typeof options.draftText === "string" && options.draftText.trim()) {
        payload.draftText = options.draftText;
      }
      if (typeof options.anchorRef === "string" && options.anchorRef.trim()) {
        payload.anchorRef = options.anchorRef.trim();
      }
      if (Array.isArray(options.evidenceRefs) && options.evidenceRefs.length > 0) {
        payload.evidenceRefs = options.evidenceRefs;
      }
      if (options.humanAnchored) {
        payload.humanAnchored = true;
      }
      if (Array.isArray(options.selectedArtifacts)) {
        payload.selectedArtifacts = options.selectedArtifacts.map((n) => Math.floor(Number(n)));
      }
      if (typeof options.dateOverride === "string" && options.dateOverride.trim()) {
        payload.dateOverride = options.dateOverride.trim();
      }
      const out = call("wasm_convert_draft_blocks", JSON.stringify(payload));
      return out
        ? JSON.parse(out)
        : {
            source: src,
            preview: "",
            convertedBlocks: 0,
            convertedArtifacts: 0,
            remainingBlocks: 0,
            changed: false,
            hasElidedProse: false,
            paraphraseLinks: [],
            evidenceCandidates: [],
            focusedDraft: null,
            effectiveDate: null,
            artifacts: [],
          };
    },
    formatScoped(fullSource, sliceText, mode = "recent") {
      const slice = String(sliceText ?? "");
      const out = call(
        "wasm_apply_mutation",
        JSON.stringify({
          op: "formatScopedScript",
          source: String(fullSource ?? ""),
          sliceText: slice,
          mode,
        }),
      );
      return out
        ? JSON.parse(out)
        : { text: slice, changed: false, preserveLines: false, hasConvertDrafts: false };
    },
    recentAnchor(source) {
      const src = String(source ?? "");
      const out = call(
        "wasm_apply_mutation",
        JSON.stringify({
          op: "recentAnchor",
          source: src,
        }),
      );
      return out
        ? JSON.parse(out)
        : { utf16Offset: src.length, line: 1, hasTrailingDrafts: false };
    },
    normalizeTag(raw) {
      const out = call("wasm_normalize_tag", String(raw ?? ""));
      return out ? out : null;
    },
    tokenizeLine(line) {
      return tokenizeLeafLine(line, (raw) => {
        const out = call("wasm_parse_ref", String(raw ?? ""));
        return out === "null" || !out ? null : JSON.parse(out);
      });
    },
    tokenizeNoteBodyLine(line) {
      return tokenizeLeafNoteBodyLine(line, (raw) => {
        const out = call("wasm_parse_ref", String(raw ?? ""));
        return out === "null" || !out ? null : JSON.parse(out);
      });
    },
    tokenizeScript(source, options = {}) {
      return tokenizeLeafScript(source, {
        ...options,
        parseRef: (raw) => {
          const out = call("wasm_parse_ref", String(raw ?? ""));
          return out === "null" || !out ? null : JSON.parse(out);
        },
      });
    },
    query(sourceOrFilesOrDoc, expr, options = {}) {
      const payload = docRequest(sourceOrFilesOrDoc, {
        query: String(expr ?? ""),
        activeTranslation: options.activeTranslation ?? "BSB",
        includeComputedRules: Boolean(options.includeComputedRules),
      });
      return JSON.parse(call("wasm_evaluate_query", JSON.stringify(payload)));
    },
    evaluateRules(sourceOrFilesOrDoc, options = {}) {
      const payload = docRequest(sourceOrFilesOrDoc, {
        activeTranslation: options.activeTranslation ?? "BSB",
      });
      const out = call("wasm_evaluate_rules", JSON.stringify(payload));
      return out ? JSON.parse(out) : [];
    },
    applyTagRules(sourceOrFilesOrDoc, options = {}) {
      const payload = docRequest(sourceOrFilesOrDoc, {
        activeTranslation: options.activeTranslation ?? "BSB",
      });
      return JSON.parse(call("wasm_apply_tag_rules", JSON.stringify(payload)));
    },

    // --- 2-Way Document Mutations, Phrase Matching & IntelliSense ---
    applyMutation(payload) {
      return call("wasm_apply_mutation", JSON.stringify(payload ?? {}));
    },
    completeLeaf(request) {
      return JSON.parse(call("wasm_complete_leaf", JSON.stringify(request ?? {})));
    },
    findPhraseSpans(text, quote, all = false) {
      if (!text || !quote) return [];
      const out = call(
        "wasm_find_phrase_spans",
        JSON.stringify({ text: String(text), quote: String(quote), all: Boolean(all) }),
      );
      return out && out !== "[]" ? JSON.parse(out) : [];
    },
    findPhraseSpan(text, quote) {
      if (!text || !quote) return null;
      const out = call(
        "wasm_find_phrase_spans",
        JSON.stringify({ text: String(text), quote: String(quote), all: false }),
      );
      if (!out || out === "[]") return null;
      const spans = JSON.parse(out);
      return spans[0] ?? null;
    },
    validateProposal(source) {
      return JSON.parse(call("wasm_validate_proposal", String(source ?? "")));
    },

    // --- Importers & Exporters (interleaf-import) ---
    detectImportFormat(content, filename = null) {
      return call("wasm_detect_import_format", JSON.stringify({ content: String(content ?? ""), filename }));
    },
    mapColorToStyle(raw, fallback = "gold") {
      return call("wasm_map_color_to_style", JSON.stringify({ raw: raw ?? null, fallback }));
    },
    normalizeDate(raw) {
      if (!raw) return null;
      const out = call("wasm_normalize_date", String(raw));
      return out ? out : null;
    },
    normalizeExternalRef(raw) {
      const out = call("wasm_normalize_external_ref", String(raw ?? ""));
      return out === "null" || !out ? null : JSON.parse(out);
    },
    importToLeaf(content, options = {}) {
      return JSON.parse(call("wasm_import_to_leaf", JSON.stringify({ content: String(content ?? ""), options })));
    },
    exportMarkdown(source, options = {}) {
      return call("wasm_export_markdown", JSON.stringify({ source: String(source ?? ""), options }));
    },
    exportObsidian(source, options = {}) {
      return JSON.parse(call("wasm_export_obsidian", JSON.stringify({ source: String(source ?? ""), options })));
    },
    exportHtml(source, options = {}) {
      return call("wasm_export_html", JSON.stringify({ source: String(source ?? ""), options }));
    },
    exportCsv(source) {
      return call("wasm_export_csv", String(source ?? ""));
    },
    exportJson(source) {
      return call("wasm_export_json", String(source ?? ""));
    },
    extractLeafContainer(bytesOrBase64) {
      let b64;
      if (typeof bytesOrBase64 === "string") {
        b64 = bytesOrBase64;
      } else {
        const bytes = toBytes(bytesOrBase64);
        if (!bytes) {
          return { ok: false, format: null, leaf: null, filename: null, error: "Expected Uint8Array, ArrayBuffer, or base64 string" };
        }
        b64 = bytesToBase64(bytes);
      }
      const raw = call("wasm_extract_leaf_container", JSON.stringify({ bytesBase64: b64 }));
      return raw ? JSON.parse(raw) : { ok: false, format: null, leaf: null, filename: null, error: "Empty WASM response" };
    },
    embedLeafContainer(bytesOrBase64, leaf, options = {}) {
      let b64;
      if (typeof bytesOrBase64 === "string") {
        b64 = bytesOrBase64;
      } else {
        const bytes = toBytes(bytesOrBase64);
        if (!bytes) {
          return { ok: false, format: null, bytes: null, error: "Expected Uint8Array, ArrayBuffer, or base64 string" };
        }
        b64 = bytesToBase64(bytes);
      }
      const payload = {
        bytesBase64: b64,
        leaf: String(leaf ?? ""),
        ...(options?.filename ? { filename: String(options.filename) } : {}),
      };
      const raw = call("wasm_embed_leaf_container", JSON.stringify(payload));
      if (!raw) {
        return { ok: false, format: null, bytes: null, error: "Empty WASM response" };
      }
      const parsed = JSON.parse(raw);
      return {
        ok: Boolean(parsed.ok),
        format: parsed.format ?? null,
        bytes: parsed.ok && parsed.bytesBase64 ? base64ToBytes(parsed.bytesBase64) : null,
        error: parsed.error ?? null,
      };
    },
    engraveScriptureLabel(source, options = {}) {
      const format = options?.format === "json" ? "json" : "svg";
      const payload = {
        format,
        source: String(source ?? ""),
        ...(options?.titleOverride ? { titleOverride: String(options.titleOverride) } : {}),
        ...(options?.scopeLabel ? { scopeLabel: String(options.scopeLabel) } : {}),
        ...(format === "svg"
          ? {
              theme: String(options?.theme ?? "paper"),
              embed: Boolean(options?.embed),
            }
          : {}),
      };
      const raw = call("wasm_engrave_scripture_label", JSON.stringify(payload));
      return raw ? JSON.parse(raw) : { ok: false, error: "Empty WASM response" };
    },
  });
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") {
    const b = Buffer.from(b64, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Synchronously instantiates an Interleaf engine from a precompiled
 * `WebAssembly.Module`, `WebAssembly.Instance`, or `ArrayBuffer`/`Uint8Array`.
 *
 * Ideal for Cloudflare Workers (`import wasm from "interleaf/wasm"`) and Node/Bun.
 */
export function createInterleafSync(wasmModuleOrBytes) {
  if (wasmModuleOrBytes instanceof WebAssembly.Instance) {
    return buildEngine(wasmModuleOrBytes);
  }
  if (wasmModuleOrBytes instanceof WebAssembly.Module) {
    return buildEngine(new WebAssembly.Instance(wasmModuleOrBytes, {}));
  }
  const bytes = toBytes(wasmModuleOrBytes);
  if (!bytes) {
    throw new TypeError("createInterleafSync expects a WebAssembly.Module, WebAssembly.Instance, or ArrayBuffer/Uint8Array");
  }
  return buildEngine(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}));
}

/**
 * Loads `interleaf_wasm.wasm` from the bundled package binary (default) or a
 * custom URL, `Response`, `ArrayBuffer`/`Uint8Array`, `WebAssembly.Module`, or
 * `WebAssembly.Instance`, returning an isolated synchronous `.leaf` engine.
 */
export async function loadInterleaf(wasmInput = new URL("./interleaf_wasm.wasm", import.meta.url)) {
  const instance = await instantiateWasm(wasmInput);
  return buildEngine(instance);
}
