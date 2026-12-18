import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

function git(args, fallback) {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return fallback;
  }
}

/**
 * Computes deterministic, zero-touch version metadata from package.json + git history:
 * - semver: base MAJOR.MINOR.PATCH from package.json (synced across Cargo, npm, iOS, CLI)
 * - build:  strictly monotonic integer from `git rev-list --count HEAD` (never collides on iOS/TestFlight/OTA)
 * - sha:    short commit SHA from `git rev-parse --short HEAD`
 * - full:   valid SemVer 2.0.0 string `${semver}+${build}.${sha}`
 */
export function getVersionInfo() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const semver = String(pkg.version || "0.1.0").trim();
  const rawCount = git(["rev-list", "--count", "HEAD"], "1");
  const build = /^\d+$/.test(rawCount) && Number(rawCount) > 0 ? Number(rawCount) : 1;
  const sha = git(["rev-parse", "--short", "HEAD"], "unknown") || "unknown";
  const full = `${semver}+${build}.${sha}`;
  return { version: semver, semver, build, sha, full };
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(selfPath);
  }
}

if (isDirectInvocation()) {
  const info = getVersionInfo();
  const flag = process.argv[2] || "--full";
  switch (flag) {
    case "--json":
      console.log(JSON.stringify(info, null, 2));
      break;
    case "--semver":
    case "--version":
      console.log(info.semver);
      break;
    case "--build":
      console.log(String(info.build));
      break;
    case "--sha":
      console.log(info.sha);
      break;
    case "--full":
      console.log(info.full);
      break;
    default:
      console.error(`Unknown flag: ${flag} (expected --full | --semver | --build | --sha | --json)`);
      process.exit(1);
  }
}
