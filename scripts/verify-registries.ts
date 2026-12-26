import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const REPO = "dpshde/interleaf";

function parseArgs(argv: string[]): { version: string; strict: boolean; json: boolean } {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string };
  let version = pkg.version;
  let strict = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") strict = true;
    else if (a === "--json") json = true;
    else if (a === "--version" || a === "-v") version = (argv[++i] ?? "").replace(/^v/, "");
    else if (a.startsWith("--version=")) version = a.slice("--version=".length).replace(/^v/, "");
    else if (!a.startsWith("-")) version = a.replace(/^v/, "");
  }
  return { version, strict, json };
}

interface ChannelCheck {
  readonly channel: string;
  readonly target: string;
  readonly status: "ok" | "pending" | "drift";
  readonly detail: string;
}

async function fetchJson(url: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "interleaf-registry-check/1.0 (+https://interleaf.bible)",
        Accept: "application/json",
      },
    });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    return { ok: true, status: res.status, data: await res.json() };
  } catch (err) {
    return { ok: false, status: 0, data: String(err) };
  }
}

async function fetchHead(url: string): Promise<number> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": "interleaf-registry-check/1.0 (+https://interleaf.bible)" },
    });
    return res.status;
  } catch {
    return 0;
  }
}

function readSwiftMeta(): { version: string | null; checksum: string | null } {
  const src = fs.readFileSync(path.join(ROOT, "Package.swift"), "utf8");
  const vm = /^let\s+releaseVersion\s*=\s*"([^"]+)"/m.exec(src);
  const cm = /^let\s+releaseChecksum\s*=\s*"([0-9a-f]{64})"/m.exec(src);
  return { version: vm?.[1] ?? null, checksum: cm?.[1] ?? null };
}

function isVersionAtLeast(ver: string, min: readonly [number, number, number]): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(ver);
  if (!m) return true;
  const tuple: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if (tuple[i]! !== min[i]!) return tuple[i]! > min[i]!;
  }
  return true;
}

async function checkNpm(name: string, expected: string): Promise<ChannelCheck> {
  const res = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "npm", target: name, status: "drift", detail: `HTTP ${res.status}` };
  }
  const live = String((res.data as { version?: string }).version ?? "");
  return {
    channel: "npm",
    target: name,
    status: live === expected ? "ok" : "drift",
    detail: live === expected ? `v${live}` : `live=${live || "missing"}, expected=${expected}`,
  };
}

async function checkPyPi(name: string, expected: string): Promise<ChannelCheck> {
  const res = await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "PyPI", target: name, status: "drift", detail: `HTTP ${res.status}` };
  }
  const d = res.data as { info?: { version?: string }; releases?: Record<string, Array<{ packagetype?: string }>> };
  const live = String(d.info?.version ?? "");
  const wheels = (d.releases?.[expected] ?? []).filter((f) => f.packagetype === "bdist_wheel").length;
  if (live === expected && wheels >= 4) {
    return { channel: "PyPI", target: name, status: "ok", detail: `v${live} (${wheels} wheels)` };
  }
  return {
    channel: "PyPI",
    target: name,
    status: "drift",
    detail: `live=${live || "missing"}, v${expected} wheels=${wheels} (expected >=4)`,
  };
}

async function checkCrate(name: string, expected: string): Promise<ChannelCheck> {
  const res = await fetchJson(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "crates.io", target: name, status: "drift", detail: `HTTP ${res.status}` };
  }
  const d = res.data as { crate?: { max_version?: string } };
  const live = String(d.crate?.max_version ?? "");
  return {
    channel: "crates.io",
    target: name,
    status: live === expected ? "ok" : "drift",
    detail: live === expected ? `v${live}` : `live=${live || "missing"}, expected=${expected}`,
  };
}

async function checkMaven(expected: string, strict: boolean): Promise<ChannelCheck> {
  const base = `https://repo1.maven.org/maven2/bible/interleaf/interleaf-android/${expected}/interleaf-android-${expected}`;
  const [pom, aar, sources, javadoc] = await Promise.all([
    fetchHead(`${base}.pom`),
    fetchHead(`${base}.aar`),
    fetchHead(`${base}-sources.jar`),
    fetchHead(`${base}-javadoc.jar`),
  ]);
  if (pom === 200 && aar === 200 && sources === 200 && javadoc === 200) {
    return {
      channel: "Maven Central",
      target: "bible.interleaf:interleaf-android",
      status: "ok",
      detail: `v${expected} (aar + pom + sources + javadoc)`,
    };
  }
  // Maven Central CDN propagation can take ~10–30 min after Sonatype Central Portal upload.
  return {
    channel: "Maven Central",
    target: "bible.interleaf:interleaf-android",
    status: strict ? "drift" : "pending",
    detail: `pom=${pom} aar=${aar} sources=${sources} javadoc=${javadoc} (CDN sync may take ~15-30m after publish)`,
  };
}

async function checkGitHubReleaseAndSwift(expected: string): Promise<ChannelCheck[]> {
  const tag = `v${expected}`;
  const res = await fetchJson(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return [
      { channel: "GitHub Releases", target: tag, status: "drift", detail: `HTTP ${res.status}` },
      { channel: "SwiftPM", target: "Package.swift", status: "drift", detail: `release ${tag} not found` },
    ];
  }
  const assets = ((res.data as { assets?: Array<{ name: string; browser_download_url: string }> }).assets ?? []);
  const names = new Set(assets.map((a) => a.name));
  const cliPrefix = isVersionAtLeast(expected, [0, 7, 0]) ? "interleaf" : "leaf";
  const requiredExact = [
    "checksums.txt",
    `${cliPrefix}_darwin_arm64.tar.gz`,
    `${cliPrefix}_darwin_amd64.tar.gz`,
    `${cliPrefix}_linux_arm64.tar.gz`,
    `${cliPrefix}_linux_amd64.tar.gz`,
    "InterleafCore.xcframework.zip",
    "InterleafCore.xcframework.zip.sha256",
    `interleaf-android-${expected}.aar`,
    `interleaf-android-${expected}.aar.sha256`,
    `interleaf-android-${expected}.pom`,
    `interleaf-android-${expected}-sources.jar`,
    `interleaf-android-${expected}-javadoc.jar`,
  ];
  const missing = requiredExact.filter((n) => !names.has(n));
  const wheels = [...names].filter((n) => n.startsWith(`interleaf_core-${expected}-`) && n.endsWith(".whl"));
  if (wheels.length < 4) missing.push(`python wheels (${wheels.length}/4)`);

  const ghCheck: ChannelCheck = {
    channel: "GitHub Releases",
    target: tag,
    status: missing.length === 0 ? "ok" : "drift",
    detail: missing.length === 0 ? `${assets.length} assets verified` : `missing: ${missing.join(", ")}`,
  };

  const swift = readSwiftMeta();
  let swiftStatus: "ok" | "drift" = "drift";
  let swiftDetail = `Package.swift version=${swift.version ?? "none"}`;
  if (swift.version === expected && swift.checksum) {
    const shaAsset = assets.find((a) => a.name === "InterleafCore.xcframework.zip.sha256");
    if (shaAsset) {
      const shaRes = await fetch(shaAsset.browser_download_url, {
        headers: { "User-Agent": "interleaf-registry-check/1.0 (+https://interleaf.bible)" },
      });
      if (shaRes.ok) {
        const remoteSha = (await shaRes.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
        if (remoteSha === swift.checksum) {
          swiftStatus = "ok";
          swiftDetail = `v${swift.version} SHA-256 ${swift.checksum.slice(0, 12)}… matched`;
        } else {
          swiftDetail = `Package.swift SHA-256 (${swift.checksum.slice(0, 12)}) != release (${remoteSha.slice(0, 12)})`;
        }
      } else {
        swiftDetail = `could not download release .sha256 (HTTP ${shaRes.status})`;
      }
    }
  }
  const swiftCheck: ChannelCheck = {
    channel: "SwiftPM",
    target: "InterleafCore",
    status: swiftStatus,
    detail: swiftDetail,
  };

  return [ghCheck, swiftCheck];
}

async function checkGoModuleTag(expected: string): Promise<ChannelCheck> {
  const encVer = encodeURIComponent(expected);
  const [rootRes, cliRes] = await Promise.all([
    fetchJson(`https://api.github.com/repos/${REPO}/git/ref/tags/v${encVer}`),
    fetchJson(`https://api.github.com/repos/${REPO}/git/ref/tags/cli/v${encVer}`),
  ]);
  if (!cliRes.ok || !cliRes.data || typeof cliRes.data !== "object") {
    return {
      channel: "Go Module",
      target: `cli/v${expected}`,
      status: "drift",
      detail: `tag cli/v${expected} missing on GitHub (HTTP ${cliRes.status})`,
    };
  }
  const resolveCommitSha = async (refObj: { object?: { type?: string; sha?: string; url?: string } }): Promise<string> => {
    const obj = refObj.object;
    if (!obj?.sha) return "";
    if (obj.type !== "tag" || !obj.url) return obj.sha;
    const tagRes = await fetchJson(obj.url);
    const tagged = tagRes.ok && tagRes.data && typeof tagRes.data === "object"
      ? (tagRes.data as { object?: { sha?: string } }).object?.sha ?? obj.sha
      : obj.sha;
    return tagged;
  };
  const cliSha = await resolveCommitSha(cliRes.data as { object?: { type?: string; sha?: string; url?: string } });
  const rootSha = rootRes.ok && rootRes.data && typeof rootRes.data === "object"
    ? await resolveCommitSha(rootRes.data as { object?: { type?: string; sha?: string; url?: string } })
    : "";
  if (rootSha && cliSha && rootSha !== cliSha) {
    return {
      channel: "Go Module",
      target: `cli/v${expected}`,
      status: "drift",
      detail: `cli/v${expected} (${cliSha.slice(0, 7)}) != v${expected} (${rootSha.slice(0, 7)})`,
    };
  }
  return {
    channel: "Go Module",
    target: `cli/v${expected}`,
    status: "ok",
    detail: `cli/v${expected}${cliSha ? ` (${cliSha.slice(0, 7)})` : ""} matched`,
  };
}

async function checkMcpRegistry(expected: string): Promise<ChannelCheck> {
  const res = await fetchJson(
    "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dpshde/interleaf",
  );
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "MCP Registry", target: "io.github.dpshde/interleaf", status: "drift", detail: `HTTP ${res.status}` };
  }
  const servers = ((res.data as { servers?: Array<{ server?: { name?: string; version?: string } }> }).servers ?? [])
    .filter((s) => s.server?.name === "io.github.dpshde/interleaf");
  const exact = servers.find((s) => s.server?.version === expected);
  if (exact) {
    return { channel: "MCP Registry", target: "io.github.dpshde/interleaf", status: "ok", detail: `v${expected} live` };
  }
  const found = servers.map((s) => s.server?.version).filter(Boolean).join(", ") || "not found";
  return {
    channel: "MCP Registry",
    target: "io.github.dpshde/interleaf",
    status: "drift",
    detail: `live=${found}, expected=${expected}`,
  };
}

interface MirrorTotals {
  readonly packs?: number;
  readonly notes?: number;
  readonly xrefs?: number;
  readonly chains?: number;
}

async function checkLibraryMirrors(): Promise<ChannelCheck> {
  const [gh, ghPacks, r2, hf] = await Promise.all([
    fetchJson("https://raw.githubusercontent.com/dpshde/interleaf-library/main/catalog.json"),
    fetchJson("https://raw.githubusercontent.com/dpshde/interleaf-library/main/packs.json"),
    fetchJson("https://interleaf.bible/library/catalog.json"),
    fetchJson("https://huggingface.co/datasets/dpshade22/open-bible-commentaries/raw/main/catalog.json"),
  ]);
  const extract = (res: { ok: boolean; status: number; data: unknown }, label: string): string | MirrorTotals => {
    if (!res.ok || !res.data || typeof res.data !== "object") return `${label}=HTTP ${res.status}`;
    const t = (res.data as { totals?: MirrorTotals }).totals;
    if (!t || typeof t.packs !== "number") return `${label}=missing totals`;
    return t;
  };
  const ght = extract(gh, "GH");
  const r2t = extract(r2, "R2");
  const hft = extract(hf, "HF");
  if (typeof ght === "string" || typeof r2t === "string" || typeof hft === "string") {
    const errs = [ght, r2t, hft].filter((x): x is string => typeof x === "string").join(", ");
    return { channel: "Library Mirrors", target: "GitHub -> R2 + HF", status: "drift", detail: errs };
  }
  const sig = (t: MirrorTotals): string => `${t.packs}p/${t.notes}n/${t.xrefs}x/${t.chains}c`;
  const [sGh, sR2, sHf] = [sig(ght), sig(r2t), sig(hft)];

  const manifestCount =
    ghPacks.ok && ghPacks.data && typeof ghPacks.data === "object" && Array.isArray((ghPacks.data as { packs?: unknown[] }).packs)
      ? (ghPacks.data as { packs: unknown[] }).packs.length
      : null;

  const mirrorsMatch = sGh === sR2 && sGh === sHf;
  const manifestMatch = manifestCount === null || manifestCount === ght.packs;
  if (mirrorsMatch && manifestMatch) {
    return {
      channel: "Library Mirrors",
      target: "GitHub -> R2 + HF",
      status: "ok",
      detail: `${ght.packs} packs · ${ght.notes} notes · ${ght.xrefs} xrefs · ${ght.chains} chains synced`,
    };
  }
  return {
    channel: "Library Mirrors",
    target: "GitHub -> R2 + HF",
    status: "drift",
    detail: `GH=${sGh}, R2=${sR2}, HF=${sHf}${!manifestMatch ? `, packs.json=${manifestCount}` : ""}`,
  };
}

function semverMajorMinorCompatible(rangeSpec: string, expected: string): boolean {
  const cleanRange = rangeSpec.trim().replace(/^[\^~]/, "");
  const r = /^(\d+)\.(\d+)\.(\d+)/.exec(cleanRange);
  const e = /^(\d+)\.(\d+)\.(\d+)/.exec(expected);
  if (!r || !e) return cleanRange === expected;
  const [rMaj, rMin, rPat] = [Number(r[1]), Number(r[2]), Number(r[3])];
  const [eMaj, eMin, ePat] = [Number(e[1]), Number(e[2]), Number(e[3])];
  if (eMaj === 0) return rMaj === 0 && rMin === eMin && rPat <= ePat;
  return rMaj === eMaj && (rMin < eMin || (rMin === eMin && rPat <= ePat));
}

async function checkStarterTemplate(expected: string): Promise<ChannelCheck> {
  const res = await fetchJson("https://raw.githubusercontent.com/dpshde/bible-app-starter/main/package.json");
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "Starter Template", target: "dpshde/bible-app-starter", status: "drift", detail: `HTTP ${res.status}` };
  }
  const dep = String((res.data as { dependencies?: { interleaf?: string } }).dependencies?.interleaf ?? "");
  const ok = Boolean(dep) && semverMajorMinorCompatible(dep, expected);
  return {
    channel: "Starter Template",
    target: "dpshde/bible-app-starter",
    status: ok ? "ok" : "drift",
    detail: ok ? `interleaf ${dep} (compatible with v${expected})` : `interleaf=${dep || "missing"}, expected compatible with v${expected}`,
  };
}

async function checkContext7(): Promise<ChannelCheck> {
  const res = await fetchJson("https://context7.com/api/v2/libs/search?libraryName=dpshde/interleaf");
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { channel: "Context7", target: "/dpshde/interleaf*", status: "pending", detail: `HTTP ${res.status}` };
  }
  const rows = ((res.data as { results?: Array<{ id?: string; state?: string }> }).results ?? [])
    .filter((r) => typeof r.id === "string" && r.id.toLowerCase().startsWith("/dpshde/"));
  const ids = rows.map((r) => r.id!);
  const hasLib = ids.includes("/dpshde/interleaf-library");
  const hasCore = ids.includes("/dpshde/interleaf");
  if (hasLib && hasCore) {
    return { channel: "Context7", target: "/dpshde/interleaf*", status: "ok", detail: ids.join(", ") };
  }
  return {
    channel: "Context7",
    target: "/dpshde/interleaf*",
    status: "pending",
    detail: `indexed=[${ids.join(", ") || "none"}] (add missing at context7.com/add-library)`,
  };
}

async function checkBloodPackage(expected: string): Promise<ChannelCheck[]> {
  if (!isVersionAtLeast(expected, [0, 16, 2])) {
    return [];
  }
  const fetchText = async (url: string): Promise<{ ok: boolean; status: number; text: string }> => {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "interleaf-registry-check/1.0 (+https://interleaf.bible)" },
      });
      if (!res.ok) return { ok: false, status: res.status, text: "" };
      return { ok: true, status: res.status, text: await res.text() };
    } catch {
      return { ok: false, status: 0, text: "" };
    }
  };
  const parseVer = (src: string): string | null => {
    const m = /^\s*version\s*:\s*"([^"]+)"/m.exec(src);
    return m ? m[1] : null;
  };
  const [mono, mirror] = await Promise.all([
    fetchText(`https://raw.githubusercontent.com/${REPO}/v${expected}/packages/blood/package.blood`),
    fetchText(`https://raw.githubusercontent.com/dpshde/leaf-blood/v${expected}/package.blood`),
  ]);
  const monoVer = mono.ok ? parseVer(mono.text) : null;
  const mirrorVer = mirror.ok ? parseVer(mirror.text) : null;
  return [
    {
      channel: "Blood (monorepo)",
      target: `${REPO}@v${expected} --path packages/blood`,
      status: monoVer === expected ? "ok" : "drift",
      detail: monoVer === expected ? `v${monoVer}` : mono.ok ? `version=${monoVer}, expected=${expected}` : `HTTP ${mono.status}`,
    },
    {
      channel: "Blood (mirror)",
      target: `dpshde/leaf-blood@v${expected}`,
      status: mirrorVer === expected ? "ok" : "drift",
      detail: mirrorVer === expected ? `v${mirrorVer}` : mirror.ok ? `version=${mirrorVer}, expected=${expected}` : `HTTP ${mirror.status}`,
    },
  ];
}

function checkGitHubVars(): ChannelCheck {
  try {
    const out = execFileSync("gh", ["variable", "list", "-R", REPO, "--json", "name,value"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const rows = JSON.parse(out) as Array<{ name: string; value: string }>;
    const map = new Map(rows.map((r) => [r.name, r.value]));
    const required = ["PUBLISH_NPM", "PUBLISH_PYPI", "PUBLISH_CRATES", "PUBLISH_MAVEN"];
    const disabled = required.filter((k) => map.get(k) !== "true");
    return {
      channel: "GitHub Actions",
      target: "PUBLISH_* vars",
      status: disabled.length === 0 ? "ok" : "drift",
      detail: disabled.length === 0 ? required.join(", ") + " = true" : `not true: ${disabled.join(", ")}`,
    };
  } catch {
    return {
      channel: "GitHub Actions",
      target: "PUBLISH_* vars",
      status: "pending",
      detail: "gh CLI unavailable or unauthenticated; skipped",
    };
  }
}

async function main(): Promise<void> {
  const { version, strict, json } = parseArgs(process.argv.slice(2));
  const [ghAndSwift, goModTag, bloodPkg, npmCore, npmEmbed, pypi, crateCore, crateImport, maven, mcpReg, libMirrors, starter, c7] =
    await Promise.all([
      checkGitHubReleaseAndSwift(version),
      checkGoModuleTag(version),
      checkBloodPackage(version),
      checkNpm("interleaf", version),
      checkNpm("interleaf-embed", version),
      checkPyPi("interleaf-core", version),
      checkCrate("interleaf-core", version),
      checkCrate("interleaf-import", version),
      checkMaven(version, strict),
      checkMcpRegistry(version),
      checkLibraryMirrors(),
      checkStarterTemplate(version),
      checkContext7(),
    ]);
  const varsCheck = checkGitHubVars();
  const results: ChannelCheck[] = [
    ...ghAndSwift,
    goModTag,
    ...bloodPkg,
    npmCore,
    npmEmbed,
    pypi,
    crateCore,
    crateImport,
    maven,
    mcpReg,
    libMirrors,
    starter,
    c7,
    varsCheck,
  ];

  if (json) {
    console.log(JSON.stringify({ version, strict, results }, null, 2));
  } else {
    console.log(`Interleaf v${version} Live Registry Parity Check:`);
    for (const r of results) {
      const mark = r.status === "ok" ? "OK" : r.status === "pending" ? "PENDING" : "DRIFT";
      console.log(`  [${mark.padEnd(7)}] ${r.channel.padEnd(16)} ${r.target.padEnd(34)} ${r.detail}`);
    }
  }

  const hasDrift = results.some((r) => r.status === "drift");
  if (hasDrift) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`verify-registries error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
