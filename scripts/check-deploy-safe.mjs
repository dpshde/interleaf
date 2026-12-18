#!/usr/bin/env node
/**
 * Mechanically enforces trunk-only production deploys so parallel sessions and
 * worktrees can NEVER silently overwrite each other's production builds.
 *
 * Invariants (all required unless INTERLEAF_ALLOW_UNSAFE_DEPLOY=1):
 *   1. Working tree must be completely clean (no uncommitted or untracked files).
 *   2. `origin/main` is fetched live and `HEAD === origin/main` (every deployed
 *      commit is already pushed to trunk, and HEAD is neither ahead nor behind).
 */

import { execFileSync } from "node:child_process";

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fail(title, details) {
  console.error(`\n[deploy-guard] REFUSING TO DEPLOY: ${title}`);
  for (const line of details) {
    console.error(`  ${line}`);
  }
  console.error("  (Emergency human override only: INTERLEAF_ALLOW_UNSAFE_DEPLOY=1)\n");
  process.exit(1);
}

if (process.env.INTERLEAF_ALLOW_UNSAFE_DEPLOY === "1") {
  console.warn("[deploy-guard] WARNING: INTERLEAF_ALLOW_UNSAFE_DEPLOY=1 set — bypassing clean/trunk checks.");
  process.exit(0);
}

let status = "";
try {
  status = git(["status", "--porcelain", "--untracked-files=normal"]);
} catch (err) {
  fail("not inside a valid git repository.", [String(err instanceof Error ? err.message : err)]);
}

if (status.length > 0) {
  const preview = status.split("\n").slice(0, 12);
  fail("working tree has uncommitted changes.", [
    "Never deploy uncommitted local edits — parallel sessions deploying origin/main will silently wipe them out.",
    "Commit your changes, rebase onto origin/main, push to origin/main, and re-run deploy.",
    "Dirty entries:",
    ...preview.map((l) => `  ${l}`),
    ...(status.split("\n").length > 12 ? [`  ... (${status.split("\n").length - 12} more)`] : []),
  ]);
}

try {
  git(["fetch", "origin", "main", "--quiet"]);
} catch (err) {
  fail("could not fetch origin/main to verify trunk parity.", [
    String(err instanceof Error ? err.message : err),
    "Check network/git auth before deploying production.",
  ]);
}

const head = git(["rev-parse", "HEAD"]);
const remoteMain = git(["rev-parse", "origin/main"]);
const shortHead = head.slice(0, 7);
const shortMain = remoteMain.slice(0, 7);

if (head !== remoteMain) {
  let isAncestor = false;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", remoteMain, head], { stdio: "ignore" });
    isAncestor = true;
  } catch {
    isAncestor = false;
  }

  if (!isAncestor) {
    fail(`HEAD (${shortHead}) is behind or diverged from origin/main (${shortMain}).`, [
      "Deploying now would overwrite newer commits already on origin/main.",
      "Run `git rebase origin/main`, re-run `bun run check`, push to origin/main, then deploy.",
    ]);
  }

  fail(`HEAD (${shortHead}) has unpushed commits ahead of origin/main (${shortMain}).`, [
    "Every production deploy must be pushed to origin/main first so parallel sessions stay in sync.",
    "Run `git push origin HEAD:main`, then re-run deploy.",
  ]);
}

console.log(`[deploy-guard] OK: clean working tree synced with origin/main (${shortHead}).`);
