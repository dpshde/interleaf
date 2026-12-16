import crypto from "crypto";
import fs from "fs";
import path from "path";

const CF_ASSETS = path.join(process.cwd(), ".cloudflare/output/v1/workers/default/assets");
const DIST = fs.existsSync(CF_ASSETS) ? CF_ASSETS : path.join(process.cwd(), "dist");
let checks = 0;

function assert(cond, msg) {
  checks++;
  if (!cond) throw new Error(`AGENTIC CHECK FAIL: ${msg}`);
}

function readDist(rel) {
  const full = path.join(DIST, rel);
  assert(fs.existsSync(full), `Missing dist/${rel}`);
  return fs.readFileSync(full, "utf8");
}

// 1. Homepage HTML must NOT be an empty SPA shell — fetch-only agents must read real content!
const html = readDist("index.html");
assert(html.includes("<h1"), "index.html missing semantic <h1> for no-JS fetch agents");
assert(html.includes('name="description"'), "index.html missing meta description");
assert(html.includes('name="is-agentic-site-type"'), "index.html missing is-agentic-site-type declaration");
assert(html.includes('rel="alternate" type="text/markdown" href="/index.md"'), "index.html missing Markdown alternate link");
assert(html.includes('application/ld+json'), "index.html missing JSON-LD structured data");
assert(html.includes('href="/llms.txt"'), "index.html missing link to /llms.txt");
assert(html.includes('href="/SPEC.md"'), "index.html missing link to /SPEC.md");
assert(html.includes('href="/skills/interleaf/SKILL.md"'), "index.html missing link to SKILL.md");

// 2. Core agent discovery files present & non-empty
const llms = readDist("llms.txt");
assert(llms.includes("# Interleaf") && llms.includes("/SPEC.md"), "llms.txt incomplete");

const robots = readDist("robots.txt");
assert(robots.includes("Allow: /") && robots.includes("Sitemap:"), "robots.txt incomplete");

const sitemap = readDist("sitemap.xml");
assert(sitemap.includes("<urlset") && sitemap.includes("/llms.txt"), "sitemap.xml incomplete");

const indexMd = readDist("index.md");
assert(indexMd.includes("# Interleaf") && indexMd.includes("curl -fsSL"), "index.md incomplete");

readDist("SPEC.md");
readDist("vectors/v0.1.json");
readDist("editors/interleaf.tmLanguage.json");
readDist("examples/romans-8-study.leaf");

// 3. Verify /.well-known/agent-skills/index.json schema + exact SHA-256 digest match!
const skillsIdx = JSON.parse(readDist(".well-known/agent-skills/index.json"));
assert(
  skillsIdx.$schema === "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  "agent-skills schema mismatch",
);
assert(Array.isArray(skillsIdx.skills) && skillsIdx.skills.length === 1, "expected 1 skill entry");
const skillEntry = skillsIdx.skills[0];
const skillFileBytes = fs.readFileSync(path.join(DIST, skillEntry.url.replace(/^\//, "")));
const expectedDigest = `sha256:${crypto.createHash("sha256").update(skillFileBytes).digest("hex")}`;
assert(skillEntry.digest === expectedDigest, `SKILL.md digest mismatch: ${skillEntry.digest} !== ${expectedDigest}`);

// 4. Verify every local link in llms.txt resolves inside dist/
for (const m of llms.matchAll(/\]\((\/[^)]+)\)/g)) {
  const rel = m[1].replace(/^\//, "");
  assert(fs.existsSync(path.join(DIST, rel)), `Broken local link in llms.txt: ${m[1]}`);
}

console.log(`ALL AGENTIC READINESS CHECKS PASSED (${checks} assertions, SKILL.md digest verified).`);
