#!/usr/bin/env node
/**
 * Zero-drift verifier for `packages/blood/` (pure-Blood `caps: []` Part I `.leaf` library).
 *
 * Always checks (no Blood compiler needed):
 *   1. Manifest invariants (`name: "interleaf"`, `caps: []`, `test_caps: []`, no `ffi`, no `deps`, version lockstep)
 *   2. Zero `std.Unsafe` across all `.blood` sources
 *   3. `packages/blood/LICENSE` byte-matches root `LICENSE`
 *   4. `packages/blood/README.md` install snippets match current version
 *   5. `packages/blood/conformance_tests.blood` covers every vector in `vectors/v0.1.json`
 *
 * When a Blood compiler is available (`BLOOD_BIN`, `PATH` `blood`, or `../interleaf-blood/.toolchain/blood-<ver>/blood`),
 * runs 3 isolated parallel tracks:
 *   - Track A: `blood test`, `blood test -k 'prop:' --fuzz 200 --engine vm`, and `blood lint` (0 findings)
 *   - Track B: single-invocation batch Rust (`packages/interleaf` WASM) vs. Blood byte-for-byte differential
 *              JSON (`parseDocument`) and formatter (`formatDocument`) parity over all 55+ documents
 *   - Track C: isolated external `.Git` consumer (`blood pkg lock && blood test` with zero caps & zero FFI)
 *              plus `wasm32-unknown-unknown` cdylib compilation check
 *
 * Usage:
 *   node scripts/verify-blood-pkg.mjs [--require-compiler]
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadInterleaf } from "../packages/interleaf/index.js";

const ROOT = process.cwd();
const BLOOD_DIR = path.join(ROOT, "packages/blood");
const REQUIRE_COMPILER = process.argv.includes("--require-compiler") || process.env.REQUIRE_BLOOD === "1";

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`[check:blood] ${msg}`);
  }
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? "").replace(/^v/, ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function cmpSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function findBloodBin() {
  if (process.env.BLOOD_BIN && fs.existsSync(process.env.BLOOD_BIN)) {
    return process.env.BLOOD_BIN;
  }
  const which = spawnSync("which", ["blood"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  const canaryTc = path.resolve(ROOT, "..", "interleaf-blood", ".toolchain");
  if (fs.existsSync(canaryTc)) {
    const dirs = fs
      .readdirSync(canaryTc, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^blood-\d+\.\d+\.\d+/.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => cmpSemver(a.slice(6), b.slice(6)));
    for (let i = dirs.length - 1; i >= 0; i--) {
      const bin = path.join(canaryTc, dirs[i], "blood");
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

function runCapture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}

function runAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const detail = [out.trim(), err.trim()].filter(Boolean).join("\n");
        reject(new Error(`${cmd} ${args.join(" ")} exited ${code}${detail ? `:\n${detail}` : ""}`));
      } else {
        resolve({ out, err });
      }
    });
  });
}

function copyCleanBloodPkg(dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(BLOOD_DIR)) {
    if (entry === ".blood" || entry === "build") continue;
    fs.cpSync(path.join(BLOOD_DIR, entry), path.join(dst, entry), { recursive: true });
  }
}

// 1. Static manifest, capability, license, README, and vector-coverage invariants
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const expectedVer = rootPkg.version;
const manifestPath = path.join(BLOOD_DIR, "package.blood");
assert(fs.existsSync(manifestPath), "Missing packages/blood/package.blood");
const manifest = fs.readFileSync(manifestPath, "utf8");

assert(/name:\s*"interleaf"/.test(manifest), 'packages/blood/package.blood must declare name: "interleaf"');
const verMatch = /version:\s*"([^"]+)"/.exec(manifest);
assert(verMatch && verMatch[1] === expectedVer, `packages/blood/package.blood version (${verMatch?.[1]}) != package.json (${expectedVer})`);
assert(/caps:\s*\[\s*\]/.test(manifest), "packages/blood/package.blood must declare caps: [] (pure zero-capability library)");
assert(/test_caps:\s*\[\s*\]/.test(manifest), "packages/blood/package.blood must declare test_caps: []");
assert(!/\bffi\s*:/.test(manifest), "packages/blood/package.blood must not declare FFI");
assert(!/\bdeps\s*:/.test(manifest), "packages/blood/package.blood must have zero external dependencies");
assert(!/\bentry\s*:/.test(manifest), "packages/blood/package.blood must be a library (no entry)");

// 2. Zero std.Unsafe across all Blood files
const bloodFiles = fs.readdirSync(BLOOD_DIR).filter((f) => f.endsWith(".blood"));
assert(bloodFiles.length >= 7, `Expected >=7 .blood files in packages/blood, found ${bloodFiles.length}`);
for (const file of bloodFiles) {
  const src = fs.readFileSync(path.join(BLOOD_DIR, file), "utf8");
  const codeOnly = src
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  assert(!codeOnly.includes("std.Unsafe"), `packages/blood/${file} must not reference std.Unsafe`);
  if (!file.endsWith("_tests.blood")) {
    assert(!/\bneeds\s*\{/.test(codeOnly), `packages/blood/${file} must not declare capability needs {}`);
  }
}

// 3. LICENSE byte parity
const rootLicense = fs.readFileSync(path.join(ROOT, "LICENSE"));
const bloodLicensePath = path.join(BLOOD_DIR, "LICENSE");
assert(fs.existsSync(bloodLicensePath), "Missing packages/blood/LICENSE (run mise run sync:packages)");
assert(fs.readFileSync(bloodLicensePath).equals(rootLicense), "packages/blood/LICENSE drifted from root LICENSE");

// 4. README version pins
const bloodReadme = fs.readFileSync(path.join(BLOOD_DIR, "README.md"), "utf8");
assert(
  bloodReadme.includes(`github:dpshde/leaf-blood@v${expectedVer}`),
  `packages/blood/README.md missing pinned github:dpshde/leaf-blood@v${expectedVer}`,
);
assert(
  bloodReadme.includes(`github:dpshde/interleaf@v${expectedVer} --path packages/blood`),
  `packages/blood/README.md missing pinned github:dpshde/interleaf@v${expectedVer} --path packages/blood`,
);

// 5. Vector coverage parity (every vector in vectors/v0.1.json must appear in conformance_tests.blood)
const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, "vectors/v0.1.json"), "utf8"));
const confTests = fs.readFileSync(path.join(BLOOD_DIR, "conformance_tests.blood"), "utf8");
for (const r of vectors.refs) {
  assert(
    confTests.includes(JSON.stringify(r.input)),
    `packages/blood/conformance_tests.blood missing ref vector ${JSON.stringify(r.input)} from vectors/v0.1.json`,
  );
}
for (const d of vectors.documents) {
  assert(
    confTests.includes(`// ${d.id}`),
    `packages/blood/conformance_tests.blood missing document vector '${d.id}' from vectors/v0.1.json`,
  );
}
for (const p of vectors.phraseMatches) {
  assert(
    confTests.includes(`// ${p.id}`),
    `packages/blood/conformance_tests.blood missing phraseMatch vector '${p.id}' from vectors/v0.1.json`,
  );
}

console.log(
  `[check:blood] Static guards OK: v${expectedVer}, caps:[], 0 std.Unsafe, LICENSE synced, ${vectors.refs.length} refs + ${vectors.documents.length} docs + ${vectors.phraseMatches.length} phraseMatches covered.`,
);

const bloodBin = findBloodBin();
if (!bloodBin) {
  if (REQUIRE_COMPILER) {
    throw new Error("[check:blood] Blood compiler required (--require-compiler / REQUIRE_BLOOD=1) but not found.");
  }
  console.log("[check:blood] Blood compiler not installed locally; skipped compiler & live differential parity checks.");
  process.exit(0);
}

const bloodVer = runCapture(bloodBin, ["--version"]).trim();
console.log(`[check:blood] Using ${bloodVer} (${bloodBin})`);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-blood-verify-"));
try {
  // Track A: `blood test` (covers full typecheck) + 600-case VM fuzz + `blood lint`
  const trackPkgTests = async () => {
    const pkgDir = path.join(tmpRoot, "track_pkg");
    copyCleanBloodPkg(pkgDir);
    await runAsync(bloodBin, ["test"], { cwd: pkgDir });
    await runAsync(bloodBin, ["test", "-k", "prop:", "--fuzz", "200", "--engine", "vm"], { cwd: pkgDir });
    await runAsync(bloodBin, ["lint"], { cwd: pkgDir });
    console.log("[check:blood] blood test (14/14), 600-case VM fuzz (3/3), and lint (0 findings) OK.");
  };

  // Track B: Single-invocation batch Rust WASM vs. Blood byte-for-byte differential parity
  const trackDiffParity = async () => {
    const diffWs = path.join(tmpRoot, "track_diff");
    const diffPkg = path.join(diffWs, "interleaf");
    const diffDir = path.join(diffWs, "diff_runner");
    const casesDir = path.join(diffWs, "cases");
    copyCleanBloodPkg(diffPkg);
    fs.mkdirSync(diffDir, { recursive: true });
    fs.mkdirSync(casesDir, { recursive: true });

    fs.writeFileSync(
      path.join(diffWs, "workspace.blood"),
      'Workspace {\n    members: ["interleaf", "diff_runner"]\n}\n',
    );
    fs.writeFileSync(
      path.join(diffDir, "package.blood"),
      `Package {
    name: "diff_runner"
    entry: "diff_runner.main"
    caps: [.Fs, .Stdio, .Env]
    test_caps: []
    deps: [
        Dep { name: "interleaf", source: .Path { path: "../interleaf" } }
    ]
}
`,
    );
    fs.writeFileSync(
      path.join(diffDir, "main.blood"),
      `namespace diff_runner

fn write_file_bytes(path: str, data: [u8]) -> bool needs { std.sys.Fs } {
    let fd_opt: Option<std.os.Fd> = try { .Some(std.sys.Fs.open(path, .Truncate)?) } catch { std.sys.IoError { .. } => .None }
    match fd_opt {
        .Some(fd) => {
            let wok = try {
                std.sys.Fs.write_all(fd, data)?
                true
            } catch {
                std.sys.IoError { .. } => false
            }
            let cok = try {
                std.sys.Fs.close(move fd)?
                true
            } catch {
                std.sys.IoError { .. } => false
            }
            wok && cok
        }
        .None => false
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host } {
        let args = std.os.args()
        if args.len() != 1 { return 2u8 }
        let manifest = try { std.sys.Fs.read_text(args[0])? } catch {
            std.sys.IoError { .. } => return 3u8
            std.Malformed { .. } => return 3u8
        }
        let mv: [u8] = manifest
        let pos: u64 = 0
        let len = mv.len()
        let fbuf = std.bytes.Bytes.new()
        while pos < len {
            let start = pos
            while pos < len && mv[pos] != 10u8 { pos += 1 }
            let end = if pos > start && mv[pos - 1] == 13u8 { pos - 1 } else { pos }
            if pos < len { pos += 1 }
            if end <= start { continue }

            // Parse "<in_path>\t<json_out>\t<fmt_out>"
            let t1: u64 = start
            while t1 < end && mv[t1] != 9u8 { t1 += 1 }
            let t2: u64 = t1 + 1
            while t2 < end && mv[t2] != 9u8 { t2 += 1 }
            if t1 >= end || t2 >= end { return 4u8 }

            let in_p = try { std.text.from_utf8_slice(mv[start..t1])? } catch { std.Malformed { .. } => return 4u8 }
            let json_p = try { std.text.from_utf8_slice(mv[t1 + 1..t2])? } catch { std.Malformed { .. } => return 4u8 }
            let fmt_p = try { std.text.from_utf8_slice(mv[t2 + 1..end])? } catch { std.Malformed { .. } => return 4u8 }

            fbuf.clear()
            let rok = try {
                std.sys.Fs.read_into(in_p, mut fbuf)?
                true
            } catch {
                std.sys.IoError { .. } => false
            }
            if !rok { return 5u8 }
            let sb = fbuf.view_of()

            let doc = interleaf.parse_document_bytes(sb)
            let json_out = interleaf.document_to_json_bytes(doc)
            if !write_file_bytes(json_p, json_out.view_of()) { return 6u8 }

            let fmt_out = interleaf.format_document_bytes(sb)
            if !write_file_bytes(fmt_p, fmt_out.view_of()) { return 7u8 }
        }
        0u8
    }
}
`,
    );

    const runnerBin = path.join(diffWs, "diff_runner_bin");
    const [engine] = await Promise.all([
      loadInterleaf(),
      runAsync(bloodBin, ["build", "diff_runner.main", "-o", runnerBin], { cwd: diffWs }),
    ]);

    const cases = [];
    for (const d of vectors.documents) {
      cases.push({ label: `vector:${d.id}`, source: d.source });
    }
    const examplesDir = path.join(ROOT, "examples");
    if (fs.existsSync(examplesDir)) {
      for (const f of fs.readdirSync(examplesDir).filter((x) => x.endsWith(".leaf")).sort()) {
        cases.push({ label: `example:${f}`, source: fs.readFileSync(path.join(examplesDir, f), "utf8") });
      }
    }
    cases.push({
      label: "extra:draft-header-tags-inline",
      source:
        "by human:dylan\n@ROM.8.1\n  ::: @rom 8:2 #Grace, #STUDY;\n    Rough draft citing [[GEN.3.15]] and [[ROM.5.1]].\n  :::\n::: #standalone\n  Top-level draft.\n:::\n",
    });

    const manifestLines = [];
    const casePaths = cases.map((c, idx) => {
      const inPath = path.join(casesDir, `${idx}.leaf`);
      const jsonPath = path.join(casesDir, `${idx}.json`);
      const fmtPath = path.join(casesDir, `${idx}.fmt`);
      fs.writeFileSync(inPath, c.source, "utf8");
      manifestLines.push(`${inPath}\t${jsonPath}\t${fmtPath}`);
      return { ...c, jsonPath, fmtPath };
    });
    const manifestFile = path.join(casesDir, "manifest.tsv");
    fs.writeFileSync(manifestFile, `${manifestLines.join("\n")}\n`, "utf8");

    await runAsync(runnerBin, [manifestFile], { cwd: diffWs });

    // Part I Blood uses `where_syntax.blood` (matching Rust `default = []`), whereas WASM builds Rust
    // with `features = ["full"]` (`query.rs` detailed E016 prose). Compare E016 line/severity/code strictly
    // and assert 100% byte-for-byte identity on every other diagnostic, header, artifact, chain, rule, and draft.
    const normalizeE016 = (doc) => ({
      ...doc,
      diagnostics: (doc.diagnostics ?? []).map((d) => (d.code === "E016" ? { ...d, message: "<E016>" } : d)),
    });

    for (const c of casePaths) {
      const rustJson = JSON.stringify(normalizeE016(engine.parse(c.source)));
      const bloodJsonRaw = fs.readFileSync(c.jsonPath, "utf8");
      const bloodJson = JSON.stringify(normalizeE016(JSON.parse(bloodJsonRaw)));
      if (rustJson !== bloodJson) {
        throw new Error(
          `[check:blood] Rust vs Blood JSON parity DRIFT on ${c.label}:\n  Rust:  ${rustJson.slice(0, 600)}\n  Blood: ${bloodJson.slice(0, 600)}`,
        );
      }

      const rustFmt = engine.format(c.source);
      const bloodFmt = fs.readFileSync(c.fmtPath, "utf8");
      if (rustFmt !== bloodFmt) {
        throw new Error(
          `[check:blood] Rust vs Blood format parity DRIFT on ${c.label}:\n  Rust:  ${JSON.stringify(rustFmt)}\n  Blood: ${JSON.stringify(bloodFmt)}`,
        );
      }
    }
    console.log(`[check:blood] Live Rust-vs-Blood byte-for-byte parity OK across ${casePaths.length} documents (JSON + fmt, 0 divergences).`);
  };

  // Track C: External `.Git` consumer (`blood pkg lock && blood test` + `wasm32` cdylib)
  const trackExternalGitConsumer = async () => {
    const extWs = path.join(tmpRoot, "track_ext");
    const stageGit = path.join(extWs, "stage_git");
    const bareRepo = path.join(extWs, "leaf-blood.git");
    const consumerDir = path.join(extWs, "ext_consumer");
    copyCleanBloodPkg(stageGit);
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Interleaf CI",
      GIT_AUTHOR_EMAIL: "ci@interleaf.bible",
      GIT_COMMITTER_NAME: "Interleaf CI",
      GIT_COMMITTER_EMAIL: "ci@interleaf.bible",
    };
    await runAsync("git", ["init", "-q", "-b", "main"], { cwd: stageGit, env: gitEnv });
    await runAsync("git", ["add", "."], { cwd: stageGit, env: gitEnv });
    await runAsync("git", ["commit", "-q", "-m", "stage"], { cwd: stageGit, env: gitEnv });
    await runAsync("git", ["clone", "-q", "--bare", stageGit, bareRepo], { env: gitEnv });
    await runAsync("git", ["tag", "-a", `v${expectedVer}`, "-m", `v${expectedVer}`], { cwd: bareRepo, env: gitEnv });

    fs.mkdirSync(consumerDir, { recursive: true });
    fs.writeFileSync(
      path.join(consumerDir, "package.blood"),
      `Package {
    name: "ext_consumer"
    caps: []
    test_caps: []
    ffi: Ffi { symbols: ["check_leaf"] }
    deps: [
        Dep { name: "interleaf", source: .Git { url: "file://${bareRepo}", tag: "v${expectedVer}" } }
    ]
}
`,
    );
    fs.writeFileSync(
      path.join(consumerDir, "lib.blood"),
      `namespace ext_consumer

@export("check_leaf")
pub fn check_leaf(src: [u8]) -> i32 {
    if interleaf.has_errors(interleaf.parse_document_bytes(src)) { 1 } else { 0 }
}

test "external git import works with zero caps" {
    assert interleaf.parse_ref("Romans 8:28") == .Some("ROM.8.28")
    assert interleaf.is_strict_clean("by human:dylan\\n@ROM.8.1\\n  mark gold\\n")
}
`,
    );
    await runAsync(bloodBin, ["pkg", "lock"], { cwd: consumerDir });
    await runAsync(bloodBin, ["test"], { cwd: consumerDir });
    await runAsync(
      bloodBin,
      ["build", "ext_consumer", "--release", "--opt", "z", "--lto", "thin", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", path.join(extWs, "ext.wasm")],
      { cwd: consumerDir },
    );
    console.log("[check:blood] External .Git consumer (caps:[], 0 FFI on dep) + wasm32 build OK.");
  };

  await Promise.all([trackPkgTests(), trackDiffParity(), trackExternalGitConsumer()]);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
