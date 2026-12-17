/**
 * Zero-dependency standalone Interleaf WASM client for browsers, Node, Bun, Deno,
 * and Cloudflare Workers.
 *
 * Wraps `interleaf_wasm.wasm` (compiled from `crates/interleaf-core`) with the
 * minimal `.leaf` operations: parse, format, canonicalize, query, mergeForSync,
 * and validateWhere.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

async function instantiateWasm(input) {
  if (input instanceof WebAssembly.Module) {
    return new WebAssembly.Instance(input, {});
  }
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const bytes = input instanceof ArrayBuffer ? input : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
    const { instance } = await WebAssembly.instantiate(bytes, {});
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
  const url = input instanceof URL ? input : new URL(String(input), import.meta.url);
  if (url.protocol === "file:") {
    const fs = await import("node:fs/promises");
    const bytes = await fs.readFile(url);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return instance;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch interleaf_wasm.wasm (${res.status})`);
  return instantiateWasm(res);
}

/**
 * Loads `interleaf_wasm.wasm` from a URL, `Response`, `ArrayBuffer`/`Uint8Array`,
 * or `WebAssembly.Module` and returns a pure, synchronous `.leaf` engine.
 */
export async function loadInterleaf(wasmInput = new URL("./interleaf_wasm.wasm", import.meta.url)) {
  const instance = await instantiateWasm(wasmInput);
  const ex = instance.exports;

  function call(fnName, input) {
    const inBytes = enc.encode(input);
    const inPtr = inBytes.length > 0 ? ex.alloc(inBytes.length) : 0;
    if (inBytes.length > 0) {
      new Uint8Array(ex.memory.buffer, inPtr, inBytes.length).set(inBytes);
    }
    const outPtr = ex[fnName](inPtr, inBytes.length);
    const outLen = ex.last_result_len();
    if (inBytes.length > 0) ex.dealloc(inPtr, inBytes.length);
    if (outPtr === 0 || outLen === 0) return "";
    const outCopy = new Uint8Array(ex.memory.buffer, outPtr, outLen).slice();
    ex.dealloc(outPtr, outLen);
    return dec.decode(outCopy);
  }

  return Object.freeze({
    parse(source) {
      return JSON.parse(call("wasm_parse_document", String(source ?? "")));
    },
    format(source) {
      return call("wasm_format_document", String(source ?? ""));
    },
    canonicalize(source) {
      return call("wasm_canonicalize_document", String(source ?? ""));
    },
    query(source, expr) {
      return JSON.parse(call("wasm_evaluate_query", JSON.stringify({ source: String(source ?? ""), query: String(expr ?? "") })));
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
    validateWhere(expr) {
      const err = call("wasm_validate_where", String(expr ?? ""));
      return err ? err : null;
    },
  });
}
