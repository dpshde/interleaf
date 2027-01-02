import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { loadInterleaf } from "../packages/interleaf/index.js";
import {
  API_VERSION,
  LIBRARY_API_LIMITS,
  LIBRARY_CATEGORIES,
  LIBRARY_CORS,
  LIBRARY_PASSAGE_TARGETS,
  PRIVATE_MCP_TOOL_NAMES,
  PUBLIC_MCP_TOOL_NAMES,
} from "./library-contract.mjs";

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
assert(html.includes('<style id="il-reader-css">'), "index.html missing inlined critical Reader CSS");
assert(html.includes("<h1"), "index.html missing semantic <h1> for no-JS fetch agents");
assert(html.includes('name="description"'), "index.html missing meta description");
assert(html.includes('name="is-agentic-site-type"'), "index.html missing is-agentic-site-type declaration");
assert(html.includes('rel="alternate" type="text/markdown" href="/index.md"'), "index.html missing Markdown alternate link");
assert(html.includes('application/ld+json'), "index.html missing JSON-LD structured data");
assert(html.includes('href="/llms.txt"'), "index.html missing link to /llms.txt");
assert(html.includes('href="/SPEC.md"'), "index.html missing link to /SPEC.md");
assert(html.includes('href="/skills/interleaf/SKILL.md"'), "index.html missing link to SKILL.md");
assert(html.includes('rel="canonical"'), "index.html missing canonical URL");
assert(html.includes('property="og:image"'), "index.html missing og:image");
assert(html.includes('property="og:type"'), "index.html missing og:type");
assert(html.includes('<html lang="en">'), "index.html missing html lang");
assert(!/agent[- ]+first/i.test(html), "index.html must not contain 'agent-first' copy or title");

// 1a. Verify public HTML/Markdown discovery pages never regress to 'agent-first' framing
for (const rel of ["about/index.html", "landing/index.html", "docs/index.html", "docs/automate/agents/index.html", "llms.txt", "index.md", "SPEC.md", "skills/interleaf/SKILL.md"]) {
  const txt = readDist(rel);
  assert(!/agent[- ]+first/i.test(txt), `dist/${rel} must not contain 'agent-first' copy`);
}

// 1b. Verify JSON-LD contains complete SoftwareApplication (with live package version & url), WebSite, and Organization
const rootPkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
const ldMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
assert(ldMatch !== null, "Missing JSON-LD script block");
const ld = JSON.parse(ldMatch[1]);
const graph = Array.isArray(ld["@graph"]) ? ld["@graph"] : [ld];
const org = graph.find((n) => n["@type"] === "Organization");
const app = graph.find((n) => n["@type"] === "SoftwareApplication");
const website = graph.find((n) => n["@type"] === "WebSite");
assert(org && org.contactPoint?.email && org.address?.["@type"] === "PostalAddress", "Organization JSON-LD incomplete");
assert(app && typeof app.url === "string" && app.url.startsWith("https://"), "SoftwareApplication JSON-LD missing url");
assert(app.softwareVersion === rootPkg.version, `index.html JSON-LD softwareVersion (${app.softwareVersion}) != package.json (${rootPkg.version})`);
assert(website && typeof website.url === "string" && website.url.startsWith("https://"), "index.html JSON-LD missing WebSite");
assert(html.includes('href="/landing"'), "index.html fallback missing internal link to /landing");

// 1c. Verify trust anchor pages (/about, /contact, /privacy) exist in HTML & Markdown with >= 500 chars each
for (const slug of ["about", "contact", "privacy"]) {
  const pageHtml = readDist(`${slug}/index.html`);
  const pageMd = readDist(`${slug}.md`);
  const plainText = pageHtml.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert(plainText.length >= 500, `/${slug} HTML text too short (${plainText.length} < 500)`);
  assert(pageMd.length >= 500, `/${slug}.md too short (${pageMd.length} < 500)`);
  assert(pageHtml.includes('href="/landing"'), `/${slug} missing internal link to /landing`);
}

// 2. Core agent discovery files present & non-empty
const llms = readDist("llms.txt");
assert(
  llms.includes("# Interleaf") &&
    llms.includes("/SPEC.md") &&
    llms.includes("/openapi.json") &&
    llms.includes("/mcp") &&
    llms.includes("dpshde/interleaf-library") &&
    llms.includes("dpshade22/open-bible-commentaries") &&
    llms.includes("server.json"),
  "llms.txt incomplete (must link SPEC, OpenAPI, MCP, server.json, and Open .leaf Library datasets)",
);

// 2b. Validate Official MCP Registry manifest (server.json) and Context7 config (context7.json)
const mcpServer = JSON.parse(fs.readFileSync(path.join(process.cwd(), "server.json"), "utf8"));
assert(mcpServer.name === "io.github.dpshde/interleaf", "server.json name must be io.github.dpshde/interleaf");
assert(mcpServer.version === rootPkg.version, `server.json version (${mcpServer.version}) != package.json (${rootPkg.version})`);
assert(
  typeof mcpServer.description === "string" && mcpServer.description.length > 0 && mcpServer.description.length <= 100,
  `server.json description must be 1..100 chars (got ${mcpServer.description?.length ?? 0})`,
);
assert(
  Array.isArray(mcpServer.remotes) &&
    mcpServer.remotes.some((r) => r?.type === "streamable-http" && typeof r.url === "string" && r.url.startsWith("https://")),
  "server.json must declare a streamable-http https remote",
);

const context7 = JSON.parse(fs.readFileSync(path.join(process.cwd(), "context7.json"), "utf8"));
assert(typeof context7.projectTitle === "string" && context7.projectTitle.length > 0 && context7.projectTitle.length <= 100, "context7.json projectTitle invalid");
assert(typeof context7.description === "string" && context7.description.length >= 10 && context7.description.length <= 500, "context7.json description invalid");
assert(Array.isArray(context7.rules) && context7.rules.length > 0, "context7.json must declare rules");
for (const rule of context7.rules) {
  assert(typeof rule === "string" && rule.length > 0 && rule.length <= 255, `context7.json rule exceeds 255 chars (${rule?.length ?? 0})`);
}

const robots = readDist("robots.txt");
assert(
  robots.includes("Allow: /") &&
    robots.includes("Disallow: /api/") &&
    robots.includes("Disallow: /ios/") &&
    robots.includes("Disallow: /live/") &&
    /^Sitemap:\s+https?:\/\/.+\/sitemap\.xml$/m.test(robots),
  "robots.txt incomplete or using relative Sitemap URL",
);

const sitemap = readDist("sitemap.xml");
assert(
  sitemap.includes("<urlset") &&
    sitemap.includes("/landing</loc>") &&
    sitemap.includes("/graph</loc>") &&
    sitemap.includes("/llms.txt</loc>") &&
    sitemap.includes("/openapi.json</loc>"),
  "sitemap.xml missing required canonical routes (/landing, /graph, /llms.txt, /openapi.json)",
);
assert(
  !sitemap.includes(".wasm</loc>") &&
    !sitemap.includes(".mjs</loc>") &&
    !sitemap.includes(".d.ts</loc>") &&
    !sitemap.includes("/docs</loc>"),
  "sitemap.xml must exclude non-HTML binary/JS assets and duplicate /docs index alias",
);
for (const m of sitemap.matchAll(/<loc>(https:\/\/[^<]+)<\/loc>/g)) {
  const loc = m[1];
  const urlPath = new URL(loc).pathname;
  if (urlPath === "/graph" || /\.[a-z0-9]+$/i.test(urlPath)) continue;
  const htmlRel = urlPath === "/" ? "index.html" : `${urlPath.replace(/^\//, "")}/index.html`;
  const routeHtml = readDist(htmlRel);
  assert(
    routeHtml.includes(`<link rel="canonical" href="${loc}"`),
    `sitemap.xml entry ${loc} does not match canonical tag in dist/${htmlRel}`,
  );
}

const openApi = JSON.parse(readDist("openapi.json"));
assert(openApi.openapi === "3.1.0", "openapi.json must declare OpenAPI 3.1.0");
assert(
  API_VERSION === rootPkg.version && openApi.info?.version === rootPkg.version,
  `OpenAPI version drift: API_VERSION=${API_VERSION}, openApi.info.version=${openApi.info?.version}, package.json=${rootPkg.version}`,
);
for (const expectedPath of [
  "/v1/leaf",
  "/v1/library/catalog",
  "/v1/library/passage/{ref}",
  "/v1/library/query",
  "/v1/library/lexicon",
  "/v1/library/lexicon/{code}",
  "/v1/library/interlinear",
  "/v1/library/interlinear/{ref}",
  "/mcp",
  "/mcp/public",
  "/api/me/grants",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/oauth/register",
]) {
  assert(Boolean(openApi.paths?.[expectedPath]), `openapi.json missing path ${expectedPath}`);
}

// 2a. Zero-drift contract lockstep: OpenAPI <-> library-contract.mjs <-> docs (library-api.md & agents.md)
{
  const privMcpDesc = openApi.paths["/mcp"]?.post?.description ?? "";
  for (const tool of PRIVATE_MCP_TOOL_NAMES) {
    assert(privMcpDesc.includes(`\`${tool}\``), `openapi.json /mcp description missing tool '${tool}'`);
  }
  const pubMcpDesc = openApi.paths["/mcp/public"]?.post?.description ?? "";
  for (const tool of PUBLIC_MCP_TOOL_NAMES) {
    assert(pubMcpDesc.includes(`\`${tool}\``), `openapi.json /mcp/public description missing tool '${tool}'`);
  }

  assert(!openApi.paths["/v1/library/query"]?.post, "openapi.json must not expose POST /v1/library/query");
  const getQueryParams = openApi.paths["/v1/library/query"]?.get?.parameters ?? [];
  const qParam = getQueryParams.find((p) => p.name === "q");
  const limitParam = getQueryParams.find((p) => p.name === "limit");
  const catParam = getQueryParams.find((p) => p.name === "category");
  assert(qParam?.schema?.maxLength === LIBRARY_API_LIMITS.maxQueryLength, "OpenAPI query q.maxLength != LIBRARY_API_LIMITS");
  assert(limitParam?.schema?.maximum === LIBRARY_API_LIMITS.maxLimit, "OpenAPI limit.maximum != LIBRARY_API_LIMITS.maxLimit");
  assert(
    JSON.stringify(catParam?.schema?.enum) === JSON.stringify(LIBRARY_CATEGORIES),
    "OpenAPI category enum != LIBRARY_CATEGORIES",
  );
  const passTargetParam = (openApi.paths["/v1/library/passage/{ref}"]?.get?.parameters ?? []).find((p) => p.name === "target");
  assert(
    JSON.stringify(passTargetParam?.schema?.enum) === JSON.stringify(LIBRARY_PASSAGE_TARGETS),
    "OpenAPI passage target enum != LIBRARY_PASSAGE_TARGETS",
  );

  for (const libPath of [
    "/v1/library/catalog",
    "/v1/library/passage/{ref}",
    "/v1/library/query",
    "/v1/library/lexicon",
    "/v1/library/lexicon/{code}",
    "/v1/library/interlinear",
    "/v1/library/interlinear/{ref}",
  ]) {
    for (const [method, op] of Object.entries(openApi.paths[libPath])) {
      const ok200 = op.responses?.["200"];
      assert(
        Boolean(ok200?.content?.["application/json"]?.schema),
        `openapi.json ${method.toUpperCase()} ${libPath} missing 200 JSON schema`,
      );
      assert(
        Boolean(ok200?.headers?.["Access-Control-Allow-Origin"]),
        `openapi.json ${method.toUpperCase()} ${libPath} missing Access-Control-Allow-Origin header`,
      );
      if (libPath === "/v1/library/passage/{ref}" || libPath === "/v1/library/query") {
        assert(
          Boolean(ok200?.content?.["text/plain"]?.schema),
          `openapi.json ${method.toUpperCase()} ${libPath} missing 200 text/plain (.leaf) schema`,
        );
      }
      for (const [code, resp] of Object.entries(op.responses ?? {})) {
        if (Number(code) >= 400) {
          assert(
            resp?.content?.["application/json"]?.schema?.$ref === "#/components/schemas/LibraryErrorResponse",
            `openapi.json ${method.toUpperCase()} ${libPath} ${code} must reference LibraryErrorResponse`,
          );
          if (code === "429") {
            assert(
              Boolean(resp?.headers?.["Retry-After"]) && Boolean(resp?.headers?.["X-RateLimit-Limit"]),
              `openapi.json ${method.toUpperCase()} ${libPath} 429 must declare Retry-After and X-RateLimit-Limit headers`,
            );
          }
        }
      }
    }
  }

  const libApiDoc = fs.readFileSync(path.join(process.cwd(), "docs/automate/library-api.md"), "utf8");
  assert(!libApiDoc.includes("POST /v1/library/query"), "docs/automate/library-api.md must not reference removed POST /v1/library/query");
  for (const requiredText of [
    "GET /v1/library/catalog",
    "GET /v1/library/passage/{ref}",
    "GET /v1/library/query",
    "GET /v1/library/lexicon`",
    "GET /v1/library/lexicon/{code}",
    "GET /v1/library/interlinear/{ref}",
    "POST /mcp/public",
    "GET /library/chapters/{BOOK}.{CH}.leaf",
    `Access-Control-Allow-Origin: ${LIBRARY_CORS.allowOrigin}`,
    `Access-Control-Allow-Methods: ${LIBRARY_CORS.allowMethods}`,
    LIBRARY_CORS.allowHeaders,
    `${LIBRARY_API_LIMITS.maxQueryLength}`,
    `${Math.round(LIBRARY_API_LIMITS.maxPostBodyBytes / 1024)} KB`,
    `${LIBRARY_API_LIMITS.maxPackIdsPerQuery}`,
    `${LIBRARY_API_LIMITS.maxPackFilesPerQuery}`,
    `${LIBRARY_API_LIMITS.maxChaptersPerQuery}`,
    `${Math.round(LIBRARY_API_LIMITS.maxRawBytesEvaluated / (1024 * 1024))} MB`,
    `${LIBRARY_API_LIMITS.maxLimit}`,
    `${LIBRARY_API_LIMITS.getRateLimitPerMinute}/min`,
    `${LIBRARY_API_LIMITS.postRateLimitPerMinute}/min`,
    "ok: false",
    ...PUBLIC_MCP_TOOL_NAMES,
  ]) {
    assert(libApiDoc.includes(requiredText), `docs/automate/library-api.md drifted — missing '${requiredText}'`);
  }

  const agentsDoc = fs.readFileSync(path.join(process.cwd(), "docs/automate/agents.md"), "utf8");
  for (const tool of PRIVATE_MCP_TOOL_NAMES) {
    assert(agentsDoc.includes(`\`${tool}\``), `docs/automate/agents.md drifted — missing private MCP tool '${tool}'`);
  }
  assert(
    agentsDoc.includes(`${PRIVATE_MCP_TOOL_NAMES.length} tools`),
    `docs/automate/agents.md drifted — expected '${PRIVATE_MCP_TOOL_NAMES.length} tools'`,
  );
}

const indexMd = readDist("index.md");
assert(indexMd.includes("# Interleaf") && indexMd.includes("curl -fsSL"), "index.md incomplete");

readDist("SPEC.md");
readDist("vectors/v0.1.json");
readDist("interleaf-core.mjs");
readDist("interleaf-core.d.ts");
assert(fs.existsSync(path.join(DIST, "interleaf_wasm.wasm")), "Missing dist/interleaf_wasm.wasm");
const srcWasmBytes = fs.readFileSync(path.join(process.cwd(), "src/core/interleaf_wasm.wasm"));
const pkgWasmPath = path.join(process.cwd(), "packages/interleaf/interleaf_wasm.wasm");
assert(fs.existsSync(pkgWasmPath), "Missing packages/interleaf/interleaf_wasm.wasm");
assert(
  crypto.createHash("sha256").update(srcWasmBytes).digest("hex") ===
    crypto.createHash("sha256").update(fs.readFileSync(pkgWasmPath)).digest("hex"),
  "packages/interleaf/interleaf_wasm.wasm is out of sync with src/core/interleaf_wasm.wasm (run bun run build:wasm)",
);
const cliWasmGzPath = path.join(process.cwd(), "cli/leaf/interleaf_wasm.wasm.gz");
assert(fs.existsSync(cliWasmGzPath), "Missing cli/leaf/interleaf_wasm.wasm.gz");
const cliWasmBytes = zlib.gunzipSync(fs.readFileSync(cliWasmGzPath));
assert(
  crypto.createHash("sha256").update(srcWasmBytes).digest("hex") ===
    crypto.createHash("sha256").update(cliWasmBytes).digest("hex"),
  "cli/leaf/interleaf_wasm.wasm.gz is out of sync with src/core/interleaf_wasm.wasm (run bun run build:wasm)",
);
readDist("editors/interleaf.tmLanguage.json");
readDist("examples/romans-8-study.leaf");

// 2b. Verify Interleaf Docs static site, Markdown mirrors, llms-full.txt, and search.json
const docsHome = readDist("docs/index.html");
assert(docsHome.includes("<h1") && docsHome.includes('href="/docs/docs.css'), "docs/index.html missing heading or stylesheet");
assert(docsHome.includes('rel="alternate" type="text/markdown"'), "docs/index.html missing markdown alternate link");
const docsCss = readDist("docs/docs.css");
assert(!/text-decoration:\s*underline/.test(docsCss), "docs/docs.css must not style text links with underline");
assert(docsCss.includes(".article :where(th, td) code"), "docs/docs.css must keep inline code chips nowrap inside tables");
assert(!/\.table-panel\s*\{[^}]*width:\s*max-content/.test(docsCss), "docs/docs.css must keep all .table-panel blocks aligned to 100% article measure (no ragged max-content widths)");
readDist("docs/docs.js");
readDist("docs/docs-embed.js");
{
  const il = await loadInterleaf();
  for (const relDoc of ["docs/learn-in-y-minutes.md", "docs/automate/embed.md"]) {
    const docMd = fs.readFileSync(path.join(process.cwd(), relDoc), "utf8");
    const liveMatch = /```interleaf\s+live(?:\s+presets)?\r?\n([\s\S]*?)\r?\n```/.exec(docMd);
    assert(liveMatch !== null, `${relDoc} missing \`\`\`interleaf live block`);
    const liveSrc = `${liveMatch[1]}\n`;
    const parsed = il.parse(liveSrc);
    assert(
      parsed.diagnostics.length === 0,
      `${relDoc} live snippet must parse with 0 diagnostics (got ${parsed.diagnostics.map((d) => `${d.code}@L${d.line}`).join(", ")})`,
    );
    assert(il.format(liveSrc) === liveSrc, `${relDoc} live snippet must be canonically formatted`);
  }
  const wbEntrySrc = fs.readFileSync(path.join(process.cwd(), "scripts/docs-embed-entry.js"), "utf8");
  const presetLeafMatches = [...wbEntrySrc.matchAll(/(?:marks|provenance|chain):\s*`([\s\S]*?)`/g)];
  assert(presetLeafMatches.length >= 3, "scripts/docs-embed-entry.js must define >= 3 interactive passage presets");
  for (let i = 0; i < presetLeafMatches.length; i++) {
    const pSrc = presetLeafMatches[i][1];
    const parsed = il.parse(pSrc);
    assert(
      parsed.diagnostics.length === 0,
      `passage preset #${i + 1} must parse with 0 diagnostics (got ${parsed.diagnostics.map((d) => `${d.code}@L${d.line}`).join(", ")})`,
    );
    assert(il.format(pSrc) === pSrc, `passage preset #${i + 1} must be canonically formatted`);
  }
  const { QUERY_SAMPLE_LEAF } = await import("./docs-bsb.mjs");
  assert(
    il.parse(QUERY_SAMPLE_LEAF).diagnostics.length === 0 && il.format(QUERY_SAMPLE_LEAF) === QUERY_SAMPLE_LEAF,
    "QUERY_SAMPLE_LEAF in scripts/docs-bsb.mjs must parse with 0 diagnostics and be canonically formatted",
  );
}
const docsPages = JSON.parse(readDist("docs/pages.json"));
assert(
  Array.isArray(docsPages.order) && docsPages.order.length >= 16 && Boolean(docsPages.pages?.["what-is-interleaf"]?.html),
  "docs/pages.json bundle incomplete",
);
{
  const constHtml = readDist("docs/constitution/index.html");
  const constMd = readDist("docs/constitution.md");
  const constEntry = docsPages.pages?.constitution;
  assert(
    constEntry &&
      constEntry.hidden === true &&
      constEntry.sourcePath === "SPEC.md" &&
      constEntry.prev === null &&
      constEntry.next === null &&
      !docsPages.order.includes("constitution"),
    "docs/constitution must be hidden from reading order/pager and track sourcePath SPEC.md",
  );
  assert(
    !docsHome.includes('data-nav-slug="constitution"') && !constHtml.includes('data-nav-slug="constitution"'),
    "docs/constitution must stay hidden from sidebar navigation",
  );
  assert(
    constHtml.includes("Principles") &&
      constHtml.includes("Where a New Idea Goes") &&
      constHtml.includes("Non-Goals") &&
      constHtml.includes("blob/main/SPEC.md") &&
      constHtml.includes('property="og:type" content="article"') &&
      constMd.includes("canonical_url:") &&
      constMd.includes("## Non-Goals") &&
      !/agent[- ]+first/i.test(constHtml),
    "docs/constitution HTML or Markdown mirror drifted from SPEC.md##Constitution",
  );
}
const docsLlmsFull = readDist("docs/llms-full.txt");
assert(
  docsLlmsFull.includes("# What's Interleaf") &&
    docsLlmsFull.includes("# .leaf Constitution") &&
    docsLlmsFull.includes("# Query Language") &&
    docsLlmsFull.includes("/mcp") &&
    docsLlmsFull.includes("/openapi.json") &&
    docsLlmsFull.includes("interleaf mcp"),
  "docs/llms-full.txt incomplete",
);
const docsSearch = JSON.parse(readDist("docs/search.json"));
assert(Array.isArray(docsSearch) && docsSearch.length >= 25, "docs/search.json should index all doc sections");
assert(
  docsSearch.some((e) => e.path === "/docs/constitution" && e.hidden === true),
  "docs/search.json must index /docs/constitution with hidden: true",
);
for (const slug of [
  "what-is-interleaf",
  "quickstart",
  "learn-in-y-minutes",
  "language/document-structure",
  "language/references",
  "language/annotations",
  "language/provenance",
  "query/rules",
  "query/queries",
  "workflows/single-and-multi-file",
  "workflows/importing",
  "workflows/export-youversion",
  "workflows/export-logos",
  "workflows/obsidian",
  "workflows/capture",
  "workflows/self-hosting",
  "automate/cli",
  "automate/agents",
  "automate/library-api",
  "automate/embed",
  "automate/build-a-client",
  "automate/live-sync",
  "reference/cli",
  "reference/diagnostics",
  "reference/conformance",
]) {
  const dHtml = readDist(`docs/${slug}/index.html`);
  const dMd = readDist(`docs/${slug}.md`);
  assert(dHtml.includes("<article") && dMd.includes("canonical_url:"), `docs/${slug} HTML or Markdown mirror malformed`);
  assert(dHtml.includes('property="og:type" content="article"'), `docs/${slug} missing article OG type`);
  const dLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(dHtml);
  assert(dLdMatch !== null && JSON.parse(dLdMatch[1])["@type"] === "BreadcrumbList", `docs/${slug} missing BreadcrumbList JSON-LD`);

  // Every non-text fenced code block across every docs page must be syntax-highlighted
  // and preserve exact source text byte-for-byte when highlight spans are stripped.
  const srcMd = fs.readFileSync(path.join(process.cwd(), "docs", `${slug}.md`), "utf8");
  const expectedFences = [];
  const srcLines = srcMd.split(/\r?\n/);
  for (let i = 0; i < srcLines.length; i++) {
    const m = /^```([a-zA-Z0-9_-]*)(?:\s+(.*))?$/.exec(srcLines[i]);
    if (!m) continue;
    const lang = m[1].toLowerCase();
    const flags = (m[2] || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const isLive =
      ((lang === "interleaf" || lang === "leaf") && flags.includes("live")) ||
      (lang === "query" && flags.includes("live"));
    i++;
    const body = [];
    while (i < srcLines.length && !/^```\s*$/.test(srcLines[i])) {
      body.push(srcLines[i]);
      i++;
    }
    if (!isLive) expectedFences.push({ lang, raw: body.join("\n") });
  }
  const renderedBlocks = [...dHtml.matchAll(/<div class="code-block"><pre><code(?: class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/g)];
  assert(
    renderedBlocks.length === expectedFences.length,
    `docs/${slug}: expected ${expectedFences.length} code blocks, found ${renderedBlocks.length}`,
  );
  const unescapeHtml = (s) =>
    s
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, ">")
      .replace(/&lt;/g, "<")
      .replace(/&amp;/g, "&");
  for (let i = 0; i < renderedBlocks.length; i++) {
    const lang = (renderedBlocks[i][1] || "").toLowerCase();
    const innerHtml = renderedBlocks[i][2];
    const plain = unescapeHtml(innerHtml.replace(/<[^>]+>/g, ""));
    assert(
      plain === expectedFences[i].raw,
      `docs/${slug} code block #${i + 1} (${lang || "plain"}) mutated source text during syntax highlighting`,
    );
    if (lang && lang !== "text" && expectedFences[i].raw.trim().length > 0) {
      assert(
        /<span class="tok-/.test(innerHtml),
        `docs/${slug} code block #${i + 1} (${lang}) is missing syntax highlighting spans`,
      );
    }
  }
}

// 2c. Verify /docs/automate/embed has a framed live sample at top and highlights bash, js, html (including embedded .leaf), and css
{
  const embedDocHtml = readDist("docs/automate/embed/index.html");
  const liveIdx = embedDocHtml.indexOf('<figure class="live-demo">');
  const installIdx = embedDocHtml.indexOf('<h2 id="install">');
  assert(
    liveIdx > 0 &&
      installIdx > liveIdx &&
      embedDocHtml.includes("<interleaf-passage ") &&
      embedDocHtml.includes('<template shadowrootmode="open">') &&
      embedDocHtml.includes("no condemnation"),
    "docs/automate/embed must pre-render live <interleaf-passage> with Declarative Shadow DOM and BSB text on byte 1",
  );
  const tourDocHtml = readDist("docs/learn-in-y-minutes/index.html");
  assert(
    tourDocHtml.includes("data-live-presets") &&
      tourDocHtml.includes('<template shadowrootmode="open">') &&
      tourDocHtml.includes("There is therefore now") === false && // BSB wording: "Therefore, there is now"
      tourDocHtml.includes("Therefore, there is now") &&
      tourDocHtml.includes('<figure class="query-demo" data-live-query>') &&
      tourDocHtml.includes('class="live-query-row"') &&
      !tourDocHtml.includes("live-query-dock") &&
      docsHome.includes("data-live-presets") &&
      docsHome.includes('<template shadowrootmode="open">') &&
      docsHome.includes('rel="modulepreload" href="/docs/docs-embed.js') &&
      docsHome.includes("data-docs-ver=") &&
      docsHome.includes('class="nav-group nav-group-collapsible"'),
    "docs/index.html and docs/learn-in-y-minutes must pre-render Declarative Shadow DOM Scripture, pre-render standalone Query Runner rows, and separate Query Runner from <interleaf-passage>",
  );
  const captureDocHtml = readDist("docs/workflows/capture/index.html");
  assert(
    captureDocHtml.includes("capture.interleaf.bible") &&
      /<code class="code-hl"><span class="tok-ai">:::<\/span>/.test(captureDocHtml) &&
      /<span class="tok-ai">:::<\/span>/.test(captureDocHtml),
    "docs/workflows/capture must document capture.interleaf.bible and highlight ::: draft containers",
  );
  const clientDocHtml = readDist("docs/automate/build-a-client/index.html");
  assert(
    clientDocHtml.includes("/v1/leaf") &&
      clientDocHtml.includes("interleaf-poke-v1") &&
      clientDocHtml.includes("mergeForSync") &&
      clientDocHtml.includes("interleaf-study.bundle"),
    "docs/automate/build-a-client must cover offline import/export, Git repo paths, and Live Sync handoff",
  );
  const liveSyncDocHtml = readDist("docs/automate/live-sync/index.html");
  assert(
    liveSyncDocHtml.includes("Preview") &&
      liveSyncDocHtml.includes("OAuth 2.1") &&
      liveSyncDocHtml.includes("API Keys") &&
      liveSyncDocHtml.includes("account.route.bible") &&
      liveSyncDocHtml.includes("/v1/leaf") &&
      liveSyncDocHtml.includes("interleaf-poke-v1") &&
      liveSyncDocHtml.includes("res.text()"),
    "docs/automate/live-sync must document Preview status, concrete origin, OAuth 2.1, API keys, /v1/leaf, text/plain 412 merge, and interleaf-poke-v1",
  );
  const headersTxt = readDist("_headers");
  assert(
    headersTxt.includes("/interleaf-core.d.ts\n  Content-Type: text/plain; charset=utf-8"),
    "dist/_headers must serve /interleaf-core.d.ts as text/plain; charset=utf-8",
  );
  assert(
    /<code class="language-bash"><span class="tok-fn">npm<\/span>/.test(embedDocHtml),
    "docs/automate/embed bash install block must highlight npm command",
  );
  assert(
    /<code class="language-js">[\s\S]*?<span class="tok-kw">import<\/span>[\s\S]*?<span class="tok-fn">defineInterleafPassage<\/span>/.test(embedDocHtml),
    "docs/automate/embed js blocks must highlight keywords and function calls",
  );
  assert(
    /<code class="language-html">[\s\S]*?<span class="tok-anchor">interleaf-passage<\/span>[\s\S]*?<span class="tok-anchor">@ROM\.8\.1-2<\/span>[\s\S]*?<span class="tok-ai">ai:gemini-4-neon<\/span>[\s\S]*?<span class="tok-strongs">G2631<\/span>/.test(embedDocHtml),
    "docs/automate/embed html blocks must highlight HTML tags and embedded .leaf syntax",
  );
  assert(
    /<code class="language-css">[\s\S]*?<span class="tok-anchor">interleaf-passage<\/span>[\s\S]*?<span class="tok-ref">--il-bg<\/span>[\s\S]*?<span class="tok-ai">::part<\/span>/.test(embedDocHtml),
    "docs/automate/embed css block must highlight selectors, custom properties, and ::part()",
  );
}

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
  const ok = fs.existsSync(path.join(DIST, rel)) || fs.existsSync(path.join(DIST, rel, "index.html"));
  assert(ok, `Broken local link in llms.txt: ${m[1]}`);
}

// 5. Verify offline PWA artifacts (manifest, service worker caching /data/, icons)
const manifest = JSON.parse(readDist("manifest.webmanifest"));
assert(
  manifest.name === "Interleaf" &&
    manifest.start_url === "/" &&
    manifest.lang === "en" &&
    manifest.dir === "ltr" &&
    manifest.launch_handler?.client_mode === "focus-existing",
  "manifest.webmanifest invalid",
);
const swJs = readDist("sw.js");
assert(
  swJs.includes('url.pathname.startsWith("/pack/")') &&
    swJs.includes('url.pathname.startsWith("/fonts/")') &&
    swJs.includes("/pack/corpus-web.ilpack") &&
    swJs.includes("/fonts/Newsreader-Variable.woff2"),
  "sw.js missing offline /pack/, /fonts/, or corpus pack precache rules",
);
for (const font of [
  "fonts/Newsreader-Variable.woff2",
  "fonts/Newsreader-Italic-Variable.woff2",
  "fonts/SourceSans3-Variable.woff2",
  "fonts/HelixMono-Regular.woff2",
  "fonts/HelixMono-Medium.woff2",
  "fonts/HelixMono-SemiBold.woff2",
  "fonts/HelixMono-Bold.woff2",
  "fonts/Puritan-Regular.woff2",
  "fonts/Puritan-Bold.woff2",
  "fonts/Literata-Variable.woff2",
  "fonts/Literata-Italic.woff2",
]) {
  assert(fs.existsSync(path.join(DIST, font)), `Missing self-hosted font dist/${font}`);
}
// 5b. Verify pre-rendered /landing shell (instant first paint, inlined CSS, self-hosted fonts, zero WASM preload)
const landingHtml = readDist("landing/index.html");
assert(landingHtml.includes('data-il-ssr="1"'), "landing/index.html missing build-time SSR markup");
assert(
  landingHtml.includes('id="integrate"') &&
    landingHtml.includes("InterleafCore") &&
    landingHtml.includes("Live Sync via OAuth 2.1") &&
    landingHtml.includes("/docs/automate/build-a-client") &&
    landingHtml.includes("/docs/automate/live-sync"),
  "landing/index.html must pre-render #integrate SDK snippets and the File Import/Export -> Live Sync Preview ladder",
);
assert(
  landingHtml.includes('id="ecosystem"') &&
    landingHtml.includes("dpshde/interleaf-library") &&
    landingHtml.includes("/docs/automate/embed") &&
    landingHtml.includes("/docs/query/queries"),
  "landing/index.html must pre-render compact #ecosystem strip linking to Open Library, Embed Widget, and Part II Queries",
);
assert(
  !landingHtml.includes("Live · route.bible") && !landingHtml.includes("Start your personal .leaf Bible with route.bible"),
  "landing/index.html must not expose route.bible login/signup chrome on the open-format landing page",
);
assert(landingHtml.includes('<style id="il-landing-css">'), "landing/index.html missing inlined landing CSS");
assert(landingHtml.includes('href="/fonts/Puritan-Bold.woff2"'), "landing/index.html missing Puritan-Bold font preload");
assert(landingHtml.includes('href="/fonts/Literata-Variable.woff2"'), "landing/index.html missing Literata font preload");
assert(/rel="preload"[^>]*vermilion-kozo[^"]*\.webp/i.test(landingHtml), "landing/index.html missing vermilion-kozo plate preload");
assert(/rel="preload"[^>]*washi-cream[^"]*\.webp/i.test(landingHtml), "landing/index.html missing washi-cream plate preload");
assert(!landingHtml.includes("fonts.googleapis.com"), "landing/index.html must not reference third-party Google Fonts");
assert(!landingHtml.includes("interleaf_wasm.wasm"), "landing/index.html must not preload WASM ahead of hero paint");
{
  const landingLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(landingHtml);
  assert(landingLdMatch !== null, "landing/index.html missing JSON-LD structured data");
  const landingGraph = JSON.parse(landingLdMatch[1])["@graph"] ?? [];
  const lApp = landingGraph.find((n) => n["@type"] === "SoftwareApplication");
  assert(
    lApp && lApp.softwareVersion === rootPkg.version,
    `landing/index.html JSON-LD softwareVersion (${lApp?.softwareVersion}) != package.json (${rootPkg.version})`,
  );
  assert(landingGraph.some((n) => n["@type"] === "WebSite"), "landing/index.html JSON-LD missing WebSite");
  assert(landingHtml.includes('href="/docs/what-is-interleaf"'), "landing/index.html footer missing link to /docs/what-is-interleaf");
}
const webPackBrFile = path.join(DIST, "data/corpus-web.ilpack.br");
assert(
  fs.existsSync(webPackBrFile),
  "Missing Brotli-11 Web corpus pack dist/data/corpus-web.ilpack.br",
);
{
  const rawPack = zlib.brotliDecompressSync(fs.readFileSync(webPackBrFile));
  assert(
    rawPack.length > 10 &&
      rawPack.subarray(0, 4).toString("ascii") === "ILPK" &&
      rawPack[4] === 1 &&
      (rawPack[5] & 1) === 1 &&
      rawPack.readUInt32LE(6) === rawPack.length - 10,
    "dist/data/corpus-web.ilpack.br failed Brotli-11 ILPK v1 header/length integrity check",
  );
}
const distAssetsDir = path.join(DIST, "assets");
if (fs.existsSync(distAssetsDir)) {
  const dupWasm = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith(".wasm"));
  assert(
    dupWasm.length === 0,
    `Duplicate WASM binary emitted into dist/assets/ (${dupWasm.join(", ")}); browser must fetch /interleaf_wasm.wasm directly`,
  );
}
for (const icon of ["favicon.svg", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
  assert(fs.existsSync(path.join(DIST, icon)), `Missing PWA icon dist/${icon}`);
}

// 6. Guard against stale "(tentative name)" branding in public outputs
for (const [label, content] of [
  ["index.html", html],
  ["index.md", indexMd],
  ["llms.txt", llms],
  ["docs/index.html", docsHome],
  ["about/index.html", readDist("about/index.html")],
  ["about.md", readDist("about.md")],
  ["SPEC.md", readDist("SPEC.md")],
  ["skills/interleaf/SKILL.md", readDist("skills/interleaf/SKILL.md")],
]) {
  assert(!/tentative\b/i.test(content), `${label} still contains stale "tentative" branding`);
}

// 6b. Verify Capture companion SEO metadata & robots.txt
{
  const captureHtml = fs.readFileSync(path.join(process.cwd(), "capture/index.html"), "utf8");
  const captureRobots = fs.readFileSync(path.join(process.cwd(), "capture/public/robots.txt"), "utf8");
  assert(
    captureHtml.includes('name="description"') &&
      captureHtml.includes('rel="canonical" href="https://capture.interleaf.bible/"') &&
      captureHtml.includes('property="og:title"'),
    "capture/index.html missing SEO metadata, canonical, or OG tags",
  );
  assert(captureRobots.includes("Allow: /") && captureRobots.includes("Disallow: /api/"), "capture/public/robots.txt incomplete");
}

console.log(`ALL AGENTIC READINESS CHECKS PASSED (${checks} assertions, SKILL.md digest & PWA verified).`);
