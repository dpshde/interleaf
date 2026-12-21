import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(EXT_DIR, "../..");
const DIST_DIR = path.join(EXT_DIR, "dist");
const SYNTAX_DIR = path.join(EXT_DIR, "syntaxes");

fs.mkdirSync(DIST_DIR, { recursive: true });
fs.mkdirSync(SYNTAX_DIR, { recursive: true });

// Keep grammar, WASM, and LICENSE single-sourced from the monorepo.
fs.copyFileSync(
  path.join(ROOT, "editors/interleaf.tmLanguage.json"),
  path.join(SYNTAX_DIR, "interleaf.tmLanguage.json"),
);
fs.copyFileSync(
  path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm"),
  path.join(DIST_DIR, "interleaf_wasm.wasm"),
);
fs.copyFileSync(
  path.join(ROOT, "LICENSE"),
  path.join(EXT_DIR, "LICENSE"),
);

execFileSync(
  "bun",
  [
    "build",
    path.join(EXT_DIR, "src/extension.ts"),
    "--target=node",
    "--format=cjs",
    "--external=vscode",
    "--minify",
    `--outfile=${path.join(DIST_DIR, "extension.js")}`,
  ],
  { stdio: "inherit" },
);

console.log(`Built VS Code extension -> ${DIST_DIR}/extension.js + interleaf_wasm.wasm`);
