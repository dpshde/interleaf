import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const CARGO_WORKSPACE_PATH = path.join(ROOT, "crates/Cargo.toml");
const CARGO_IMPORT_PATH = path.join(ROOT, "crates/interleaf-import/Cargo.toml");
const NPM_PKG_PATH = path.join(ROOT, "packages/interleaf/package.json");
const EMBED_PKG_PATH = path.join(ROOT, "packages/interleaf-embed/package.json");
const ROOT_PKG_PATH = path.join(ROOT, "package.json");
const ROOT_LICENSE_PATH = path.join(ROOT, "LICENSE");
const NPM_LICENSE_PATH = path.join(ROOT, "packages/interleaf/LICENSE");
const EMBED_LICENSE_PATH = path.join(ROOT, "packages/interleaf-embed/LICENSE");
const PYTHON_PYPROJECT_PATH = path.join(ROOT, "packages/python/pyproject.toml");
const PYTHON_LICENSE_PATH = path.join(ROOT, "packages/python/LICENSE");
const ANDROID_POM_PATH = path.join(ROOT, "packages/android/pom.xml");
const ANDROID_LICENSE_PATH = path.join(ROOT, "packages/android/LICENSE");
const SWIFT_PACKAGE_PATH = path.join(ROOT, "Package.swift");
const FLAKE_NIX_PATH = path.join(ROOT, "flake.nix");
const CLI_MAIN_GO_PATH = path.join(ROOT, "cli/cmd/interleaf/main.go");
const VSCODE_PKG_PATH = path.join(ROOT, "editors/vscode/package.json");
const OBSIDIAN_MANIFEST_PATH = path.join(ROOT, "editors/obsidian/manifest.json");
const OBSIDIAN_VERSIONS_PATH = path.join(ROOT, "editors/obsidian/versions.json");
const OBSIDIAN_PKG_PATH = path.join(ROOT, "editors/obsidian/package.json");
const MCP_SERVER_JSON_PATH = path.join(ROOT, "server.json");
const SEARCH_PACK_BR_PATH = path.join(ROOT, "src/data/search-pack.json.br");
const CLI_SEARCH_PACK_GZ_PATH = path.join(ROOT, "cli/internal/bible/search-pack.json.gz");
const IOS_PBXPROJ_PATH = path.join(ROOT, "ios/Interleaf.xcodeproj/project.pbxproj");
const IOS_PROJ_GEN_SCRIPT = path.join(ROOT, "scripts/generate-ios-xcodeproj.py");
const ROOT_README_PATH = path.join(ROOT, "README.md");
const SWIFT_README_PATH = path.join(ROOT, "packages/swift/README.md");
const ANDROID_README_PATH = path.join(ROOT, "packages/android/README.md");

function bumpSemver(current, spec) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current || "");
  if (!m) throw new Error(`Cannot bump non-semver current version: "${current}"`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  return spec;
}

function readIosMarketingVersion(pbxproj) {
  const matches = Array.from(pbxproj.matchAll(/MARKETING_VERSION = ([^;]+);/g), (m) => m[1].trim());
  if (matches.length === 0) return null;
  const unique = new Set(matches);
  return unique.size === 1 ? matches[0] : `MISMATCH(${Array.from(unique).join(", ")})`;
}

function parseArgs(argv) {
  let nextVersion = null;
  let swiftChecksum = null;
  let flakeChecksums = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version" || a === "-v") {
      nextVersion = argv[++i] ?? "";
    } else if (a.startsWith("--version=")) {
      nextVersion = a.slice("--version=".length);
    } else if (a === "--swift-checksum") {
      swiftChecksum = argv[++i] ?? "";
    } else if (a.startsWith("--swift-checksum=")) {
      swiftChecksum = a.slice("--swift-checksum=".length);
    } else if (a === "--flake-checksums") {
      const maybeVal = argv[i + 1];
      if (maybeVal && !maybeVal.startsWith("-")) {
        flakeChecksums = argv[++i];
      } else {
        flakeChecksums = "";
      }
    } else if (a.startsWith("--flake-checksums=")) {
      flakeChecksums = a.slice("--flake-checksums=".length);
    } else if (!a.startsWith("-")) {
      nextVersion = a;
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return { nextVersion, swiftChecksum, flakeChecksums };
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

function readCliGoVersion(goSrc) {
  const m = /^var\s+version\s*=\s*"([^"]+)"/m.exec(goSrc);
  return m ? m[1] : null;
}

function replaceCliGoVersion(goSrc, version) {
  const next = goSrc.replace(/^(var\s+version\s*=\s*")([^"]+)(")/m, `$1${version}$3`);
  if (next === goSrc && readCliGoVersion(goSrc) !== version) {
    throw new Error("Could not update var version in cli/cmd/interleaf/main.go");
  }
  return next;
}

function readPythonVersion(toml) {
  const m = /^version\s*=\s*"([^"]+)"/m.exec(toml);
  return m ? m[1] : null;
}

function replacePythonVersion(toml, version) {
  const next = toml.replace(/^(version\s*=\s*")([^"]+)(")/m, `$1${version}$3`);
  if (next === toml && readPythonVersion(toml) !== version) {
    throw new Error("Could not update version in packages/python/pyproject.toml");
  }
  return next;
}

function readAndroidPomVersion(xml) {
  const m = /<artifactId>interleaf-android<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(xml);
  return m ? m[1] : null;
}

function replaceAndroidPomVersion(xml, version) {
  const next = xml.replace(
    /(<artifactId>interleaf-android<\/artifactId>\s*<version>)([^<]+)(<\/version>)/,
    `$1${version}$3`,
  );
  if (next === xml && readAndroidPomVersion(xml) !== version) {
    throw new Error("Could not update version in packages/android/pom.xml");
  }
  return next;
}

function readSwiftPackageVersion(swiftSrc) {
  const m = /^let\s+releaseVersion\s*=\s*"([^"]+)"/m.exec(swiftSrc);
  return m ? m[1] : null;
}

function replaceSwiftPackageVersion(swiftSrc, version) {
  const next = swiftSrc.replace(/^(let\s+releaseVersion\s*=\s*")([^"]+)(")/m, `$1${version}$3`);
  if (next === swiftSrc && readSwiftPackageVersion(swiftSrc) !== version) {
    throw new Error("Could not update releaseVersion in Package.swift");
  }
  return next;
}

function replaceSwiftPackageChecksum(swiftSrc, checksum) {
  if (!/^[0-9a-f]{64}$/.test(checksum)) {
    throw new Error(`Invalid SwiftPM SHA-256 checksum: "${checksum}" (expected 64 lowercase hex chars)`);
  }
  const next = swiftSrc.replace(/^(let\s+releaseChecksum\s*=\s*")([^"]+)(")/m, `$1${checksum}$3`);
  if (next === swiftSrc && !swiftSrc.includes(`let releaseChecksum = "${checksum}"`)) {
    throw new Error("Could not update releaseChecksum in Package.swift");
  }
  return next;
}

const FLAKE_ASSETS = [
  ["aarch64-darwin", "interleaf_darwin_arm64.tar.gz"],
  ["x86_64-darwin", "interleaf_darwin_amd64.tar.gz"],
  ["aarch64-linux", "interleaf_linux_arm64.tar.gz"],
  ["x86_64-linux", "interleaf_linux_amd64.tar.gz"],
];

function hexSha256ToNixSri(hex) {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Invalid SHA-256 hex digest: "${hex}"`);
  }
  return `sha256-${Buffer.from(clean, "hex").toString("base64")}`;
}

function parseChecksumsTxt(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

function updateFlakeNix(flakeSrc, version, checksumsMap) {
  let next = flakeSrc.replace(/^(\s*releaseVersion\s*=\s*")([^"]+)(";)/m, `$1${version}$3`);
  if (next === flakeSrc && !flakeSrc.includes(`releaseVersion = "${version}";`)) {
    throw new Error("Could not update releaseVersion in flake.nix");
  }
  for (const [nixSys, asset] of FLAKE_ASSETS) {
    const hex = checksumsMap.get(asset);
    if (!hex) throw new Error(`checksums.txt missing SHA-256 entry for ${asset}`);
    const sri = hexSha256ToNixSri(hex);
    const blockRe = new RegExp(
      `(${nixSys}\\s*=\\s*\\{[\\s\\S]*?asset\\s*=\\s*"${asset.replace(/\./g, "\\.")}";[\\s\\S]*?hash\\s*=\\s*")([^"]+)(";)`,
    );
    const updated = next.replace(blockRe, `$1${sri}$3`);
    if (updated === next && !next.includes(`hash = "${sri}";`)) {
      throw new Error(`Could not update ${nixSys} (${asset}) hash in flake.nix`);
    }
    next = updated;
  }
  return next;
}

function readReadmeSwiftVersion(md) {
  const m = /\.package\(url:\s*"https:\/\/github\.com\/dpshde\/interleaf",\s*from:\s*"([^"]+)"\)/.exec(md);
  return m ? m[1] : null;
}

function replaceReadmeSwiftVersion(md, version) {
  return md.replace(
    /(\.package\(url:\s*"https:\/\/github\.com\/dpshde\/interleaf",\s*from:\s*")([^"]+)("\))/g,
    `$1${version}$3`,
  );
}

function readReadmeAndroidVersion(md) {
  const m = /bible\.interleaf:interleaf-android:(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(md);
  return m ? m[1] : null;
}

function replaceReadmeAndroidVersion(md, version) {
  return md
    .replace(/(bible\.interleaf:interleaf-android:)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g, `$1${version}`)
    .replace(/(interleaf-android-)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(\.aar)/g, `$1${version}$3`);
}

function syncLicense() {
  const src = fs.readFileSync(ROOT_LICENSE_PATH);
  let updated = false;
  for (const dest of [NPM_LICENSE_PATH, EMBED_LICENSE_PATH, PYTHON_LICENSE_PATH, ANDROID_LICENSE_PATH]) {
    if (fs.existsSync(path.dirname(dest)) && (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(src))) {
      fs.writeFileSync(dest, src);
      updated = true;
    }
  }
  return updated;
}

function syncCliSearchPack() {
  if (!fs.existsSync(SEARCH_PACK_BR_PATH)) return false;
  const rawJson = zlib.brotliDecompressSync(fs.readFileSync(SEARCH_PACK_BR_PATH));
  const gz = zlib.gzipSync(rawJson, { level: 9 });
  // Zero gzip header mtime (bytes 4..7) and OS byte (byte 9) for cross-platform byte determinism
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  gz[9] = 0xff;
  if (!fs.existsSync(CLI_SEARCH_PACK_GZ_PATH) || !fs.readFileSync(CLI_SEARCH_PACK_GZ_PATH).equals(gz)) {
    fs.writeFileSync(CLI_SEARCH_PACK_GZ_PATH, gz);
    return true;
  }
  return false;
}

const { nextVersion: rawNextVersion, swiftChecksum, flakeChecksums } = parseArgs(process.argv.slice(2));

if (flakeChecksums !== null) {
  if (!fs.existsSync(FLAKE_NIX_PATH)) {
    throw new Error("Missing flake.nix in repository root");
  }
  const rootVer = JSON.parse(fs.readFileSync(ROOT_PKG_PATH, "utf8")).version;
  const spec = flakeChecksums.trim();
  let targetVersion = rootVer;
  let sumsText = "";
  if (spec && fs.existsSync(spec)) {
    sumsText = fs.readFileSync(spec, "utf8");
    if (rawNextVersion) targetVersion = rawNextVersion.replace(/^v/, "");
  } else {
    targetVersion = (spec || rawNextVersion || rootVer).replace(/^v/, "");
    if (!SEMVER_RE.test(targetVersion)) {
      throw new Error(`Invalid version for --flake-checksums: "${targetVersion}"`);
    }
    const url = `https://github.com/dpshde/interleaf/releases/download/v${targetVersion}/checksums.txt`;
    const res = await fetch(url, {
      headers: { "User-Agent": "interleaf-sync-packages/1.0 (+https://interleaf.bible)" },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
    }
    sumsText = await res.text();
  }
  const sumsMap = parseChecksumsTxt(sumsText);
  const currentFlake = fs.readFileSync(FLAKE_NIX_PATH, "utf8");
  const nextFlake = updateFlakeNix(currentFlake, targetVersion, sumsMap);
  const changed = nextFlake !== currentFlake;
  if (changed) fs.writeFileSync(FLAKE_NIX_PATH, nextFlake);
  console.log(
    `${changed ? "Updated" : "Verified"} flake.nix at v${targetVersion} (${FLAKE_ASSETS.length} Nix SRI hashes synced from checksums.txt).`,
  );
  process.exit(0);
}

if (swiftChecksum !== null) {
  const swiftSrc = fs.readFileSync(SWIFT_PACKAGE_PATH, "utf8");
  fs.writeFileSync(SWIFT_PACKAGE_PATH, replaceSwiftPackageChecksum(swiftSrc, swiftChecksum.trim().toLowerCase()));
  console.log(`Updated Package.swift releaseChecksum to ${swiftChecksum.trim().toLowerCase()}.`);
  if (rawNextVersion === null) {
    process.exit(0);
  }
}

if (rawNextVersion !== null) {
  const currentVersion = readWorkspaceVersion(fs.readFileSync(CARGO_WORKSPACE_PATH, "utf8"));
  const nextVersion = bumpSemver(currentVersion, rawNextVersion);
  if (!SEMVER_RE.test(nextVersion)) {
    console.error(`Invalid semver version: "${rawNextVersion}" (expected patch | minor | major | e.g. 0.2.0)`);
    process.exit(1);
  }

  const wsToml = fs.readFileSync(CARGO_WORKSPACE_PATH, "utf8");
  fs.writeFileSync(CARGO_WORKSPACE_PATH, replaceWorkspaceVersion(wsToml, nextVersion));

  const impToml = fs.readFileSync(CARGO_IMPORT_PATH, "utf8");
  fs.writeFileSync(CARGO_IMPORT_PATH, replaceImportCoreDepVersion(impToml, nextVersion));

  for (const jsonPath of [
    NPM_PKG_PATH,
    EMBED_PKG_PATH,
    ROOT_PKG_PATH,
    VSCODE_PKG_PATH,
    OBSIDIAN_MANIFEST_PATH,
    OBSIDIAN_PKG_PATH,
    MCP_SERVER_JSON_PATH,
  ]) {
    if (!fs.existsSync(jsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    pkg.version = nextVersion;
    if (jsonPath === EMBED_PKG_PATH && pkg.peerDependencies?.interleaf) {
      pkg.peerDependencies.interleaf = `^${nextVersion}`;
    }
    fs.writeFileSync(jsonPath, JSON.stringify(pkg, null, 2) + "\n");
  }

  if (fs.existsSync(OBSIDIAN_MANIFEST_PATH) && fs.existsSync(OBSIDIAN_VERSIONS_PATH)) {
    const obsManifest = JSON.parse(fs.readFileSync(OBSIDIAN_MANIFEST_PATH, "utf8"));
    const obsVersions = JSON.parse(fs.readFileSync(OBSIDIAN_VERSIONS_PATH, "utf8"));
    obsVersions[nextVersion] = obsManifest.minAppVersion;
    fs.writeFileSync(OBSIDIAN_VERSIONS_PATH, JSON.stringify(obsVersions, null, 2) + "\n");
  }

  if (fs.existsSync(CLI_MAIN_GO_PATH)) {
    const cliGo = fs.readFileSync(CLI_MAIN_GO_PATH, "utf8");
    fs.writeFileSync(CLI_MAIN_GO_PATH, replaceCliGoVersion(cliGo, nextVersion));
  }

  if (fs.existsSync(PYTHON_PYPROJECT_PATH)) {
    const pyToml = fs.readFileSync(PYTHON_PYPROJECT_PATH, "utf8");
    fs.writeFileSync(PYTHON_PYPROJECT_PATH, replacePythonVersion(pyToml, nextVersion));
  }

  if (fs.existsSync(ANDROID_POM_PATH)) {
    const pomXml = fs.readFileSync(ANDROID_POM_PATH, "utf8");
    fs.writeFileSync(ANDROID_POM_PATH, replaceAndroidPomVersion(pomXml, nextVersion));
  }

  if (fs.existsSync(SWIFT_PACKAGE_PATH)) {
    const swiftSrc = fs.readFileSync(SWIFT_PACKAGE_PATH, "utf8");
    fs.writeFileSync(SWIFT_PACKAGE_PATH, replaceSwiftPackageVersion(swiftSrc, nextVersion));
  }

  if (fs.existsSync(ROOT_README_PATH)) {
    const md = fs.readFileSync(ROOT_README_PATH, "utf8");
    fs.writeFileSync(ROOT_README_PATH, replaceReadmeAndroidVersion(replaceReadmeSwiftVersion(md, nextVersion), nextVersion));
  }
  if (fs.existsSync(SWIFT_README_PATH)) {
    const md = fs.readFileSync(SWIFT_README_PATH, "utf8");
    fs.writeFileSync(SWIFT_README_PATH, replaceReadmeSwiftVersion(md, nextVersion));
  }
  if (fs.existsSync(ANDROID_README_PATH)) {
    const md = fs.readFileSync(ANDROID_README_PATH, "utf8");
    fs.writeFileSync(ANDROID_README_PATH, replaceReadmeAndroidVersion(md, nextVersion));
  }

  syncLicense();
  syncCliSearchPack();

  // Keep ios/Interleaf.xcodeproj MARKETING_VERSION aligned with package.json
  if (fs.existsSync(IOS_PROJ_GEN_SCRIPT)) {
    execFileSync("python3", [IOS_PROJ_GEN_SCRIPT], { cwd: ROOT, stdio: "inherit" });
  }

  // Keep crates/Cargo.lock aligned with the bumped workspace version
  execFileSync("cargo", ["metadata", "--manifest-path", CARGO_WORKSPACE_PATH, "--format-version", "1"], {
    stdio: ["ignore", "ignore", "inherit"],
  });

  console.log(
    `Updated Interleaf version to ${nextVersion} across Cargo crates, npm, Python, Android POM, Package.swift, root package.json, Go CLI, editors (VS Code + Obsidian), and ios/Interleaf.xcodeproj.`,
  );
  process.exit(0);
}

// Default sync mode: refresh LICENSE + CLI SearchPack mirrors and assert version lockstep across all manifests
const licenseUpdated = syncLicense();
const searchPackUpdated = syncCliSearchPack();
const embedPkg = JSON.parse(fs.readFileSync(EMBED_PKG_PATH, "utf8"));
const embedPeerInterleaf = typeof embedPkg.peerDependencies?.interleaf === "string"
  ? embedPkg.peerDependencies.interleaf.replace(/^\^/, "")
  : null;
const versions = {
  "crates/Cargo.toml": readWorkspaceVersion(fs.readFileSync(CARGO_WORKSPACE_PATH, "utf8")),
  "crates/interleaf-import/Cargo.toml (interleaf-core dep)": readImportCoreDepVersion(
    fs.readFileSync(CARGO_IMPORT_PATH, "utf8"),
  ),
  "packages/interleaf/package.json": JSON.parse(fs.readFileSync(NPM_PKG_PATH, "utf8")).version,
  "packages/interleaf-embed/package.json": embedPkg.version,
  "packages/interleaf-embed/package.json (peer interleaf)": embedPeerInterleaf,
  "package.json": JSON.parse(fs.readFileSync(ROOT_PKG_PATH, "utf8")).version,
  ...(fs.existsSync(CLI_MAIN_GO_PATH)
    ? { "cli/cmd/interleaf/main.go (var version)": readCliGoVersion(fs.readFileSync(CLI_MAIN_GO_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(PYTHON_PYPROJECT_PATH)
    ? { "packages/python/pyproject.toml": readPythonVersion(fs.readFileSync(PYTHON_PYPROJECT_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(ANDROID_POM_PATH)
    ? { "packages/android/pom.xml": readAndroidPomVersion(fs.readFileSync(ANDROID_POM_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(SWIFT_PACKAGE_PATH)
    ? { "Package.swift (releaseVersion)": readSwiftPackageVersion(fs.readFileSync(SWIFT_PACKAGE_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(VSCODE_PKG_PATH)
    ? { "editors/vscode/package.json": JSON.parse(fs.readFileSync(VSCODE_PKG_PATH, "utf8")).version }
    : {}),
  ...(fs.existsSync(OBSIDIAN_MANIFEST_PATH)
    ? { "editors/obsidian/manifest.json": JSON.parse(fs.readFileSync(OBSIDIAN_MANIFEST_PATH, "utf8")).version }
    : {}),
  ...(fs.existsSync(OBSIDIAN_MANIFEST_PATH) && fs.existsSync(OBSIDIAN_VERSIONS_PATH)
    ? (() => {
        const om = JSON.parse(fs.readFileSync(OBSIDIAN_MANIFEST_PATH, "utf8"));
        const ov = JSON.parse(fs.readFileSync(OBSIDIAN_VERSIONS_PATH, "utf8"));
        return {
          "editors/obsidian/versions.json": ov[om.version] === om.minAppVersion ? om.version : null,
        };
      })()
    : {}),
  ...(fs.existsSync(OBSIDIAN_PKG_PATH)
    ? { "editors/obsidian/package.json": JSON.parse(fs.readFileSync(OBSIDIAN_PKG_PATH, "utf8")).version }
    : {}),
  ...(fs.existsSync(MCP_SERVER_JSON_PATH)
    ? { "server.json": JSON.parse(fs.readFileSync(MCP_SERVER_JSON_PATH, "utf8")).version }
    : {}),
  ...(fs.existsSync(IOS_PBXPROJ_PATH)
    ? { "ios/Interleaf.xcodeproj (MARKETING_VERSION)": readIosMarketingVersion(fs.readFileSync(IOS_PBXPROJ_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(ROOT_README_PATH)
    ? {
        "README.md (SwiftPM snippet)": readReadmeSwiftVersion(fs.readFileSync(ROOT_README_PATH, "utf8")),
        "README.md (Android Maven snippet)": readReadmeAndroidVersion(fs.readFileSync(ROOT_README_PATH, "utf8")),
      }
    : {}),
  ...(fs.existsSync(SWIFT_README_PATH)
    ? { "packages/swift/README.md (SwiftPM snippet)": readReadmeSwiftVersion(fs.readFileSync(SWIFT_README_PATH, "utf8")) }
    : {}),
  ...(fs.existsSync(ANDROID_README_PATH)
    ? { "packages/android/README.md (Android Maven snippet)": readReadmeAndroidVersion(fs.readFileSync(ANDROID_README_PATH, "utf8")) }
    : {}),
};

const unique = new Set(Object.values(versions));
if (unique.size !== 1 || unique.has(null) || unique.has(undefined)) {
  console.error("PACKAGE VERSION DRIFT DETECTED:");
  for (const [k, v] of Object.entries(versions)) {
    console.error(`  ${k}: ${v}`);
  }
  console.error("Run `mise run pkg:version -- <patch|minor|major|semver>` to align all packages cleanly.");
  process.exit(1);
}

const [ver] = Array.from(unique);
console.log(
  `Packages synced at v${ver} (Cargo crates, npm, Python, Android POM, Package.swift, root workspace, Go CLI, editors, iOS project${licenseUpdated ? ", LICENSE refreshed" : ""}${searchPackUpdated ? ", CLI search-pack.json.gz refreshed" : ""}).`,
);
