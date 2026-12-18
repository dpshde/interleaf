import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const CARGO_WORKSPACE_PATH = path.join(ROOT, "crates/Cargo.toml");
const CARGO_IMPORT_PATH = path.join(ROOT, "crates/interleaf-import/Cargo.toml");
const NPM_PKG_PATH = path.join(ROOT, "packages/interleaf/package.json");
const ROOT_PKG_PATH = path.join(ROOT, "package.json");
const ROOT_LICENSE_PATH = path.join(ROOT, "LICENSE");
const NPM_LICENSE_PATH = path.join(ROOT, "packages/interleaf/LICENSE");

function parseArgs(argv) {
  let nextVersion = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version" || a === "-v") {
      nextVersion = argv[++i] ?? "";
    } else if (a.startsWith("--version=")) {
      nextVersion = a.slice("--version=".length);
    } else if (!a.startsWith("-")) {
      nextVersion = a;
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return { nextVersion };
}

function readWorkspaceVersion(toml) {
  const m = /\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(toml);
  return m ? m[1] : null;
}

function readImportCoreDepVersion(toml) {
  const m = /^interleaf-core\s*=\s*\{[^}]*version\s*=\s*"([^"]+)"/m.exec(toml);
  return m ? m[1] : null;
}

function replaceWorkspaceVersion(toml, version) {
  const next = toml.replace(
    /(\[workspace\.package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${version}$3`,
  );
  if (next === toml && readWorkspaceVersion(toml) !== version) {
    throw new Error("Could not update [workspace.package] version in crates/Cargo.toml");
  }
  return next;
}

function replaceImportCoreDepVersion(toml, version) {
  const next = toml.replace(
    /(^interleaf-core\s*=\s*\{[^}]*version\s*=\s*")([^"]+)(")/m,
    `$1${version}$3`,
  );
  if (next === toml && readImportCoreDepVersion(toml) !== version) {
    throw new Error("Could not update interleaf-core version pin in crates/interleaf-import/Cargo.toml");
  }
  return next;
}

function syncLicense() {
  const src = fs.readFileSync(ROOT_LICENSE_PATH);
  if (!fs.existsSync(NPM_LICENSE_PATH) || !fs.readFileSync(NPM_LICENSE_PATH).equals(src)) {
    fs.writeFileSync(NPM_LICENSE_PATH, src);
    return true;
  }
  return false;
}

const { nextVersion } = parseArgs(process.argv.slice(2));

if (nextVersion !== null) {
  if (!SEMVER_RE.test(nextVersion)) {
    console.error(`Invalid semver version: "${nextVersion}" (expected e.g. 0.2.0)`);
    process.exit(1);
  }

  const wsToml = fs.readFileSync(CARGO_WORKSPACE_PATH, "utf8");
  fs.writeFileSync(CARGO_WORKSPACE_PATH, replaceWorkspaceVersion(wsToml, nextVersion));

  const impToml = fs.readFileSync(CARGO_IMPORT_PATH, "utf8");
  fs.writeFileSync(CARGO_IMPORT_PATH, replaceImportCoreDepVersion(impToml, nextVersion));

  for (const jsonPath of [NPM_PKG_PATH, ROOT_PKG_PATH]) {
    const pkg = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    pkg.version = nextVersion;
    fs.writeFileSync(jsonPath, JSON.stringify(pkg, null, 2) + "\n");
  }

  syncLicense();

  // Keep crates/Cargo.lock aligned with the bumped workspace version
  execFileSync("cargo", ["metadata", "--manifest-path", CARGO_WORKSPACE_PATH, "--format-version", "1"], {
    stdio: ["ignore", "ignore", "inherit"],
  });

  console.log(
    `Updated Interleaf package version to ${nextVersion} across crates/Cargo.toml, crates/interleaf-import/Cargo.toml, crates/Cargo.lock, packages/interleaf/package.json, and package.json.`,
  );
  process.exit(0);
}

// Default sync mode: refresh LICENSE mirror and assert version lockstep across all manifests
const licenseUpdated = syncLicense();
const versions = {
  "crates/Cargo.toml": readWorkspaceVersion(fs.readFileSync(CARGO_WORKSPACE_PATH, "utf8")),
  "crates/interleaf-import/Cargo.toml (interleaf-core dep)": readImportCoreDepVersion(
    fs.readFileSync(CARGO_IMPORT_PATH, "utf8"),
  ),
  "packages/interleaf/package.json": JSON.parse(fs.readFileSync(NPM_PKG_PATH, "utf8")).version,
  "package.json": JSON.parse(fs.readFileSync(ROOT_PKG_PATH, "utf8")).version,
};

const unique = new Set(Object.values(versions));
if (unique.size !== 1 || unique.has(null) || unique.has(undefined)) {
  console.error("PACKAGE VERSION DRIFT DETECTED:");
  for (const [k, v] of Object.entries(versions)) {
    console.error(`  ${k}: ${v}`);
  }
  console.error("Run `mise run pkg:version -- <semver>` to align all packages cleanly.");
  process.exit(1);
}

const [ver] = Array.from(unique);
console.log(
  `Packages synced at v${ver} (Cargo crates, packages/interleaf, root workspace${licenseUpdated ? ", LICENSE refreshed" : ""}).`,
);
