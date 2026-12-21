import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(PLUGIN_DIR, "../..");
const DIST_DIR = path.join(PLUGIN_DIR, "dist");

fs.mkdirSync(DIST_DIR, { recursive: true });
fs.rmSync(path.join(DIST_DIR, "interleaf_wasm.wasm"), { force: true });

const wasmSrcPath = path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm");
const wasmGz = zlib.gzipSync(fs.readFileSync(wasmSrcPath), { level: 9 });
// Zero gzip mtime (bytes 4..7) & OS byte (byte 9) for cross-OS byte-for-byte determinism
wasmGz[4] = 0;
wasmGz[5] = 0;
wasmGz[6] = 0;
wasmGz[7] = 0;
wasmGz[9] = 0xff;
const wasmGzB64 = wasmGz.toString("base64");

for (const [src, dest] of [
  [path.join(PLUGIN_DIR, "manifest.json"), path.join(DIST_DIR, "manifest.json")],
  [path.join(PLUGIN_DIR, "styles.css"), path.join(DIST_DIR, "styles.css")],
  [path.join(ROOT, "LICENSE"), path.join(DIST_DIR, "LICENSE")],
]) {
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o644);
}

const outFile = path.join(DIST_DIR, "main.js");
execFileSync(
  "bun",
  [
    "build",
    path.join(PLUGIN_DIR, "src/main.ts"),
    "--target=browser",
    "--format=cjs",
    "--external=obsidian",
    "--external=@codemirror/autocomplete",
    "--external=@codemirror/commands",
    "--external=@codemirror/language",
    "--external=@codemirror/lint",
    "--external=@codemirror/search",
    "--external=@codemirror/state",
    "--external=@codemirror/view",
    "--minify",
    `--outfile=${outFile}`,
  ],
  { stdio: "inherit" },
);

const rawBundle = fs.readFileSync(outFile, "utf8").replace(/\bimport\.meta\?\.\s*env\b/g, "undefined");
if (/\bimport\.meta\b/.test(rawBundle)) {
  throw new Error(`Unexpected import.meta remaining in CJS bundle ${outFile}`);
}
const finalBundle = `const __INTERLEAF_WASM_GZ_B64__=${JSON.stringify(wasmGzB64)};\n${rawBundle}`;
fs.writeFileSync(outFile, finalBundle, "utf8");
fs.chmodSync(outFile, 0o644);

console.log(
  `Built Obsidian plugin -> ${DIST_DIR}/{main.js,manifest.json,styles.css} (main.js ${(Buffer.byteLength(finalBundle) / 1024).toFixed(0)} KB incl. embedded WASM)`,
);
