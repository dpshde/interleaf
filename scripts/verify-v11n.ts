import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { engMaxVerse, getEngVerseCounts, initInterleafWasm } from "../src/core/wasm-bridge";

let checks = 0;
function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`V11N CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

const ROOT = process.cwd();

// 1. Single-source-of-truth versification: no duplicate TS versification table.
const duplicateTablePath = path.join(ROOT, "src/core/v11n-eng.ts");
assert(
  !fs.existsSync(duplicateTablePath),
  "Duplicate TS versification table src/core/v11n-eng.ts must not exist; Rust interleaf-core via WASM is the single source of truth",
);

// 2. Embedded CLI WASM must match freshly built browser/JS WASM byte-for-byte.
const srcWasmPath = path.join(ROOT, "src/core/interleaf_wasm.wasm");
const cliWasmGzPath = path.join(ROOT, "cli/internal/leaf/interleaf_wasm.wasm.gz");
assert(fs.existsSync(srcWasmPath), "Missing src/core/interleaf_wasm.wasm (run bun run build:wasm)");
assert(fs.existsSync(cliWasmGzPath), "Missing cli/internal/leaf/interleaf_wasm.wasm.gz (run bun run build:wasm)");

const srcWasmHash = crypto.createHash("sha256").update(fs.readFileSync(srcWasmPath)).digest("hex");
const cliWasmHash = crypto
  .createHash("sha256")
  .update(zlib.gunzipSync(fs.readFileSync(cliWasmGzPath)))
  .digest("hex");
assert(
  srcWasmHash === cliWasmHash,
  `Embedded CLI WASM hash (${cliWasmHash.slice(0, 12)}) does not match src/core/interleaf_wasm.wasm (${srcWasmHash.slice(0, 12)})`,
);

// 3. Canonical Paratext eng.vrs checks via WASM bridge (regression guard for MAT 12 = 50).
await initInterleafWasm();
const counts = getEngVerseCounts();
const bookCount = Object.keys(counts).length;
assert(bookCount === 85, `Expected 85 canonical eng.vrs books (66 Protestant + 19 DC), got ${bookCount}`);

const mat12 = engMaxVerse("MAT", 12);
assert(mat12 === 50, `Expected Matthew 12 verse count to be 50, got ${mat12}`);
assert(counts.MAT?.length === 28, `Expected MAT to have 28 chapters, got ${counts.MAT?.length}`);
assert(engMaxVerse("GEN", 1) === 31, `Expected GEN 1 = 31, got ${engMaxVerse("GEN", 1)}`);
assert(engMaxVerse("PSA", 119) === 176, `Expected PSA 119 = 176, got ${engMaxVerse("PSA", 119)}`);
assert(engMaxVerse("REV", 22) === 21, `Expected REV 22 = 21, got ${engMaxVerse("REV", 22)}`);
assert(engMaxVerse("MAT", 29) === null, "Expected MAT 29 to be out of range (null)");

console.log(`ALL V11N SINGLE-SOURCE CHECKS PASSED (${checks} assertions, MAT 12 = ${mat12}, 85 books, WASM SHA-256 synced).`);
