import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(PLUGIN_DIR, "../..");
const DIST_DIR = path.join(PLUGIN_DIR, "dist");

fs.mkdirSync(DIST_DIR, { recursive: true });

// Keep WASM binary, manifest, styles, and LICENSE single-sourced alongside built main.js.
fs.copyFileSync(
  path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm"),
  path.join(DIST_DIR, "interleaf_wasm.wasm"),
);
fs.copyFileSync(
  path.join(PLUGIN_DIR, "manifest.json"),
  path.join(DIST_DIR, "manifest.json"),
);
fs.copyFileSync(
  path.join(PLUGIN_DIR, "styles.css"),
  path.join(DIST_DIR, "styles.css"),
);
fs.copyFileSync(
  path.join(ROOT, "LICENSE"),
  path.join(DIST_DIR, "LICENSE"),
);

const outFile = path.join(DIST_DIR, "main.js");
execFileSync(
  "bun",
  [
    "build",
    path.join(PLUGIN_DIR, "src/main.ts"),
    "--target=browser",
    "--format=cjs",
    "--external=obsidian",
    "--minify",
    `--outfile=${outFile}`,
  ],
  { stdio: "inherit" },
);

// Guard CJS hosts (Obsidian / Electron) against upstream `import.meta?.env` in bundled deps.
const bundled = fs.readFileSync(outFile, "utf8").replace(/\bimport\.meta\?\.\s*env\b/g, "undefined");
if (/\bimport\.meta\b/.test(bundled)) {
  throw new Error(`Unexpected import.meta remaining in CJS bundle ${outFile}`);
}
fs.writeFileSync(outFile, bundled, "utf8");

console.log(`Built Obsidian plugin -> ${DIST_DIR}/{main.js,manifest.json,styles.css,interleaf_wasm.wasm}`);
