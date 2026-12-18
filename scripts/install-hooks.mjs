#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

if (process.env.CI === "true" || process.env.CI === "1") {
  process.exit(0);
}

const verbose = process.argv.includes("--verbose");
const ROOT = process.cwd();
const HOOKS_DIR = path.join(ROOT, ".githooks");

if (!fs.existsSync(HOOKS_DIR)) {
  process.exit(0);
}

// Verify we are inside a git working tree
try {
  execFileSync("git", ["rev-parse", "--git-dir"], { stdio: "ignore" });
} catch {
  process.exit(0);
}

// Ensure every tracked hook script is executable
for (const name of ["pre-commit", "pre-push"]) {
  const full = path.join(HOOKS_DIR, name);
  if (!fs.existsSync(full)) continue;
  const st = fs.statSync(full);
  if ((st.mode & 0o111) !== 0o111) {
    fs.chmodSync(full, 0o755);
  }
}

let current = "";
try {
  current = execFileSync("git", ["config", "--get", "core.hooksPath"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {
  current = "";
}

if (current !== ".githooks") {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "ignore" });
  console.log("[interleaf] Installed git hooks (core.hooksPath = .githooks).");
} else if (verbose) {
  console.log("[interleaf] Git hooks already active (core.hooksPath = .githooks).");
}
