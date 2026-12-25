import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = process.cwd();
const PKG_DIR = path.join(ROOT, "packages/interleaf-embed");
const CORE_PKG_DIR = path.join(ROOT, "packages/interleaf");

let checks = 0;
function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`EMBED PKG CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

// 1. Verify packages/interleaf-embed manifest, peerDependencies, zero runtime deps, version & LICENSE parity
const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
const corePkg = JSON.parse(fs.readFileSync(path.join(CORE_PKG_DIR, "package.json"), "utf8"));
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

assert(pkg.name === "interleaf-embed", `expected package name 'interleaf-embed', got ${pkg.name}`);
assert(pkg.type === "module", "packages/interleaf-embed must be type: module");
assert(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, "packages/interleaf-embed must have zero bundled dependencies");
assert(
  pkg.peerDependencies?.["@faith-tools/bible-sdk"] === rootPkg.dependencies?.["@faith-tools/bible-sdk"],
  `peerDependencies['@faith-tools/bible-sdk'] (${pkg.peerDependencies?.["@faith-tools/bible-sdk"]}) must match root package.json (${rootPkg.dependencies?.["@faith-tools/bible-sdk"]})`,
);
assert(pkg.peerDependencies?.interleaf === `^${corePkg.version}`, `peerDependencies.interleaf must be '^${corePkg.version}', got '${pkg.peerDependencies?.interleaf}'`);
assert(pkg.version === corePkg.version, `version drift: interleaf-embed=${pkg.version} !== interleaf=${corePkg.version}`);

for (const required of ["index.js", "index.d.ts", "core.js", "core.d.ts", "README.md", "LICENSE"]) {
  assert(Array.isArray(pkg.files) && pkg.files.includes(required), `packages/interleaf-embed files[] missing ${required}`);
  assert(fs.existsSync(path.join(PKG_DIR, required)), `packages/interleaf-embed/${required} missing on disk`);
}
assert(
  fs.readFileSync(path.join(ROOT, "LICENSE")).equals(fs.readFileSync(path.join(PKG_DIR, "LICENSE"))),
  "packages/interleaf-embed/LICENSE must match root LICENSE (run mise run sync:packages)",
);

// 2. Verify zero duplicated canon/v11n tables, zero .leaf parser duplication, and zero direct 'interleaf' import in core.js
const coreJs = fs.readFileSync(path.join(PKG_DIR, "core.js"), "utf8");
const indexJs = fs.readFileSync(path.join(PKG_DIR, "index.js"), "utf8");
const embedJs = coreJs + "\n" + indexJs;
for (const forbidden of [
  "RAW_BOOKS",
  "Wisdom of Solomon",
  "eng_book_verse_counts",
  "parseLeaf",
  "function normalizePhrase",
  "function normalizeChar",
  "tokenizeLeafDisplay",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]) {
  assert(!embedJs.includes(forbidden), `packages/interleaf-embed must delegate parsing/v11n/phrase-matching/tokenizing to interleaf and avoid external font CDNs (found '${forbidden}')`);
}
assert(
  !/from\s+["']interleaf["']|import\(\s*["']interleaf["']\s*\)/.test(coreJs),
  "packages/interleaf-embed/core.js must never directly import 'interleaf' (prevents duplicate WASM bundles in hosts like /landing)",
);
const ctorSlice = /constructor\(\)\s*\{([\s\S]*?)\n  get editable\(\)/.exec(coreJs);
assert(
  ctorSlice !== null &&
    coreJs.includes("_commitLiveSheet") &&
    coreJs.includes("_hasSettled") &&
    !ctorSlice[1].includes("_shadow.replaceChildren"),
  "packages/interleaf-embed/core.js must preserve Declarative Shadow DOM in constructor() and commit initial Scripture + chrome atomically",
);

// 2b. Verify MARK_STYLES, brand palette tokens, and observedAttributes stay in sync with core & docs
const { MARK_STYLES } = await import("../src/core/parser");
for (const style of MARK_STYLES) {
  assert(coreJs.includes(`.il-hl-${style}`), `core.js missing mark style class '.il-hl-${style}'`);
}
const rootStylesCss = fs.readFileSync(path.join(ROOT, "src/styles.css"), "utf8");
for (const hex of ["#c33d29", "#683ea1", "#1d6840", "#1b1a18"]) {
  assert(
    rootStylesCss.toLowerCase().includes(hex) && coreJs.toLowerCase().includes(hex),
    `Brand semantic token ${hex} drifted between src/styles.css and packages/interleaf-embed/core.js`,
  );
}
const obsMatch = /observedAttributes\s*=\s*\[([\s\S]*?)\]/.exec(coreJs);
assert(obsMatch !== null, "Missing static observedAttributes in core.js");
const observedAttrs = Array.from(obsMatch![1].matchAll(/"([a-z-]+)"/g), (m) => m[1]);
assert(observedAttrs.length >= 9, `Expected >= 9 observedAttributes, found ${observedAttrs.length}`);
const embedDocMd = fs.readFileSync(path.join(ROOT, "docs/automate/embed.md"), "utf8");
const embedReadmeMd = fs.readFileSync(path.join(PKG_DIR, "README.md"), "utf8");
for (const attr of observedAttrs) {
  assert(embedDocMd.includes(`\`${attr}\``), `docs/automate/embed.md missing documented attribute \`${attr}\``);
  assert(embedReadmeMd.includes(`\`${attr}\``), `packages/interleaf-embed/README.md missing documented attribute \`${attr}\``);
}

// 2c. Verify upstream @faith-tools/bible-sdk runtime contract (catches pre-1.0 upstream breaks immediately)
const { aoLabProvider } = await import("@faith-tools/bible-sdk/providers/ao-lab");
assert(
  typeof aoLabProvider?.id === "string" &&
    typeof aoLabProvider?.defaultVersionId === "string" &&
    typeof aoLabProvider?.getPassage === "function",
  "@faith-tools/bible-sdk/providers/ao-lab contract broke",
);
const sdkTypesDts = fs.readFileSync(
  path.join(ROOT, "node_modules/@faith-tools/bible-sdk/dist/types/index.d.ts"),
  "utf8",
);
assert(
  sdkTypesDts.includes("BIBLE_SDK_PASSAGE_TAG") && sdkTypesDts.includes("defineScripturePassage"),
  "@faith-tools/bible-sdk missing expected BIBLE_SDK_PASSAGE_TAG or defineScripturePassage export",
);

// 3. Test splitRefForBibleSdk + createBibleSdkSource with real Rust WASM engine, vectors/v0.1.json & mock BibleProvider
const { loadInterleaf } = await import("../packages/interleaf/index.js");
const {
  createBibleSdkSource,
  findScriptureRefs,
  splitRefForBibleSdk,
  INTERLEAF_PASSAGE_TAG,
} = await import("../packages/interleaf-embed/index.js");

assert(INTERLEAF_PASSAGE_TAG === "interleaf-passage", "INTERLEAF_PASSAGE_TAG mismatch");
const engine = await loadInterleaf();

// Every engine.<method>(...) call in core.js must exist on the real interleaf WASM engine
const calledEngineMethods = new Set(Array.from(coreJs.matchAll(/\bengine\.([a-zA-Z0-9_]+)\s*\(/g), (m) => m[1]));
assert(calledEngineMethods.size >= 4, `expected >= 4 engine method calls in core.js, found ${calledEngineMethods.size}`);
for (const method of calledEngineMethods) {
  assert(
    typeof (engine as unknown as Record<string, unknown>)[method] === "function",
    `core.js calls engine.${method}() which is missing from packages/interleaf`,
  );
}

const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, "vectors/v0.1.json"), "utf8"));
let splitChecked = 0;
for (const r of vectors.refs) {
  if (r.invalid) continue;
  const segs = splitRefForBibleSdk(engine, r.canonical);
  const parsed = engine.parseRef(r.canonical);
  if (parsed?.chapter === null) {
    assert(segs.length === 0, `book-only vector '${r.canonical}' must split to []`);
  } else {
    assert(segs.length >= 1, `vector '${r.canonical}' failed to split for bible-sdk`);
    for (const seg of segs) {
      assert(
        /^[1-4A-Z][A-Z0-9]{2}\.[1-9]\d*(?:\.[1-9]\d*(?:-[1-9]\d*)?)?$/.test(seg),
        `split segment '${seg}' from '${r.canonical}' violates bible-sdk PassageId regex`,
      );
    }
  }
  splitChecked++;
}
assert(splitChecked >= 10, `expected >= 10 ref vectors verified, checked ${splitChecked}`);

assert(JSON.stringify(splitRefForBibleSdk(engine, "ROM.8.1-2")) === '["ROM.8.1-2"]', "single-chapter split failed");
assert(
  JSON.stringify(splitRefForBibleSdk(engine, "ISA.52.13-53.5")) === '["ISA.52.13-15","ISA.53.1-5"]',
  "cross-chapter Isaiah split failed",
);
assert(
  JSON.stringify(splitRefForBibleSdk(engine, "GEN.1.1-2.3")) === '["GEN.1.1-31","GEN.2.1-3"]',
  "cross-chapter Genesis split failed",
);
assert(JSON.stringify(splitRefForBibleSdk(engine, "ROM.5-8", 3)) === '["ROM.5","ROM.6","ROM.7"]', "chapter cap split failed");
assert(JSON.stringify(splitRefForBibleSdk(engine, "ROM")) === "[]", "book-only split must return []");

let calls = 0;
const mockProvider = {
  id: "mock",
  defaultVersionId: "BSB",
  async getPassage(versionId: string, passageId: string) {
    calls++;
    return {
      html: `<span class="scripture-verse"><sup class="scripture-verse-number">1</sup>Text for ${passageId}</span>`,
      version: { id: versionId, abbreviation: versionId, title: `Mock ${versionId}` },
      attribution: "Mock Attribution",
      attributionHtml: "<a href=\"https://example.com\">Mock Attribution</a>",
      direction: "ltr" as const,
      cache: { expiresAt: Date.now() + 60_000 },
    };
  },
};

const source = createBibleSdkSource(engine, mockProvider);
assert(source.peek?.("ISA.52.13-53.5", "BSB") === undefined, "peek before fetch must be undefined");
const isa = await source.getPassage("ISA.52.13-53.5", "BSB");
assert(calls === 2, `expected 2 provider calls for cross-chapter Isaiah, got ${calls}`);
assert(isa.ref === "ISA.52.13-53.5", `unexpected canonical ref ${isa.ref}`);
assert(isa.html.includes("ISA.52.13-15") && isa.html.includes("Chapter 53") && isa.html.includes("ISA.53.1-5"), "stitched HTML missing chapter break or segments");
assert(source.peek?.("ISA.52.13-53.5", "BSB")?.ref === "ISA.52.13-53.5", "peek after fetch must return cached passage");

// 3b. Test findScriptureRefs (Rust booksCatalog + parseRef validation, zero false positives)
const prose =
  "See Romans 8:1-2, Isa. 52:13–53:12, 1 Cor 13:4-7, Ps 23:1, Jn 3:16, Wisdom 2:23, and Ex. 20:1. " +
  "Ignore out-of-bounds Romans 13:15, lowercase mark 2:1, and prose Is 3:15 good?";
const verseMatches = findScriptureRefs(engine, prose);
assert(
  JSON.stringify(verseMatches.map((m) => m.canonical)) ===
    JSON.stringify(["ROM.8.1-2", "ISA.52.13-53.12", "1CO.13.4-7", "PSA.23.1", "JHN.3.16", "WIS.2.23", "EXO.20.1"]),
  `findScriptureRefs verse matches drifted: ${JSON.stringify(verseMatches.map((m) => m.canonical))}`,
);
const chProse = "Read Psalm 23 and Romans 8 alongside Isaiah 52-53, not Romans 17 or mark 2.";
assert(findScriptureRefs(engine, chProse).length === 0, "default findScriptureRefs must not match bare chapters");
const chMatches = findScriptureRefs(engine, chProse, { matchChapters: true });
assert(
  JSON.stringify(chMatches.map((m) => m.canonical)) === JSON.stringify(["PSA.23", "ROM.8", "ISA.52-53"]),
  `findScriptureRefs chapter matches drifted: ${JSON.stringify(chMatches.map((m) => m.canonical))}`,
);

// 4. Verify strict TypeScript consumer checks (NodeNext + Bundler) and `npm pack --dry-run`
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-embed-ts-"));
try {
  fs.mkdirSync(path.join(tmpDir, "node_modules/@faith-tools"), { recursive: true });
  fs.symlinkSync(PKG_DIR, path.join(tmpDir, "node_modules/interleaf-embed"), "dir");
  fs.symlinkSync(CORE_PKG_DIR, path.join(tmpDir, "node_modules/interleaf"), "dir");
  fs.symlinkSync(path.join(ROOT, "node_modules/@faith-tools/bible-sdk"), path.join(tmpDir, "node_modules/@faith-tools/bible-sdk"), "dir");
  fs.symlinkSync(path.join(ROOT, "node_modules/effect"), path.join(tmpDir, "node_modules/effect"), "dir");
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "embed-consumer", type: "module" }));
  const consumerTs = path.join(tmpDir, "consumer.ts");
  fs.writeFileSync(
    consumerTs,
    `import { loadInterleaf } from "interleaf";
import { aoLabProvider } from "@faith-tools/bible-sdk/providers/ao-lab";
import {
  autolinkScripture,
  createBibleSdkSource,
  defineInterleafPassage,
  findScriptureRefs,
  splitRefForBibleSdk,
  type InterleafPassageElement,
} from "interleaf-embed";
import {
  autolinkScripture as autolinkScriptureCore,
  defineInterleafPassage as defineInterleafPassageCore,
} from "interleaf-embed/core";

export async function run(): Promise<readonly string[]> {
  const engine = await loadInterleaf();
  defineInterleafPassage({ engine, provider: aoLabProvider });
  defineInterleafPassageCore({ engine, provider: aoLabProvider });
  const src = createBibleSdkSource(engine, aoLabProvider);
  void src;
  void autolinkScripture;
  void autolinkScriptureCore;
  const refs = findScriptureRefs(engine, "See Romans 8:1-2.");
  void refs;
  const el = document.createElement("interleaf-passage") as InterleafPassageElement;
  el.editable = true;
  el.leafSource = "by human:dylan\\n@ROM.8.1-2\\n  mark blue \\"no condemnation\\"\\n";
  return splitRefForBibleSdk(engine, "ISA.52.13-53.5");
}
`,
  );

  const tscBin = path.join(ROOT, "node_modules/.bin/tsc");
  await Promise.all([
    execFileAsync(
      tscBin,
      [
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--target",
        "ES2022",
        "--lib",
        "ES2022,DOM,DOM.Iterable",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        consumerTs,
      ],
      { cwd: tmpDir },
    ),
    execFileAsync(
      tscBin,
      [
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--target",
        "ES2022",
        "--lib",
        "ES2022,DOM,DOM.Iterable",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        consumerTs,
      ],
      { cwd: tmpDir },
    ),
    execFileAsync("npm", ["pack", "--dry-run", "--json"], { cwd: PKG_DIR }).then(({ stdout }) => {
      const parsed = JSON.parse(stdout) as
        | Array<{ files?: Array<{ path: string }> }>
        | Record<string, { files?: Array<{ path: string }> }>;
      const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
      const files = (entry?.files ?? []).map((f) => f.path);
      for (const req of ["index.js", "index.d.ts", "core.js", "core.d.ts", "README.md", "LICENSE", "package.json"]) {
        assert(files.includes(req), `npm pack output missing ${req}`);
      }
      assert(files.length === 7, `expected exactly 7 packed files, got ${files.join(", ")}`);
    }),
  ]);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`Embed package check passed (${checks} checks: packages/interleaf-embed, cross-chapter splitting, TS NodeNext+Bundler, npm pack).`);
