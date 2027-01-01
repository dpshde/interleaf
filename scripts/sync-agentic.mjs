import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { buildDocs } from "./build-docs.mjs";
import { buildOpenApiSpec } from "./openapi-spec.mjs";
import { syncQlShards } from "./sync-ql-shards.mjs";
import { getVersionInfo } from "./version.mjs";

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(srcRel, destRel) {
  const src = path.join(ROOT, srcRel);
  const dest = path.join(PUBLIC, destRel);
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return fs.readFileSync(src);
}

// 1. Copy canonical single-source-of-truth files into public/ (never duplicated by hand!)
copyFile("SPEC.md", "SPEC.md");
copyFile("vectors/v0.1.json", "vectors/v0.1.json");
copyFile("editors/interleaf.tmLanguage.json", "editors/interleaf.tmLanguage.json");
copyFile("examples/romans-8-study.leaf", "examples/romans-8-study.leaf");
copyFile("examples/strongs-chesed.leaf", "examples/strongs-chesed.leaf");
// Copy canonical curated Study Lenses into public/lenses/ for direct static downloads (/lenses/*.leaf)
const LENSES_SRC_DIR = path.join(ROOT, "library/lenses");
const LENSES_OUT_DIR = path.join(PUBLIC, "lenses");
fs.rmSync(LENSES_OUT_DIR, { recursive: true, force: true });
if (fs.existsSync(LENSES_SRC_DIR)) {
  for (const name of fs.readdirSync(LENSES_SRC_DIR).sort()) {
    if (!name.endsWith(".leaf")) continue;
    copyFile(`library/lenses/${name}`, `lenses/${name}`);
  }
}
const skillBytes = copyFile("skills/interleaf/SKILL.md", "skills/interleaf/SKILL.md");

// 1b. Emit deterministic build version manifest (`/version.json`) derived from package.json + git
const versionInfo = getVersionInfo();
fs.writeFileSync(
  path.join(PUBLIC, "version.json"),
  JSON.stringify(
    {
      version: versionInfo.version,
      build: versionInfo.build,
      sha: versionInfo.sha,
      full: versionInfo.full,
    },
    null,
    2,
  ) + "\n",
);
copyFile("skills/interleaf/SKILL.md", ".well-known/agent-skills/interleaf/SKILL.md");
copyFile("src/core/interleaf_wasm.wasm", "interleaf_wasm.wasm");
if (fs.existsSync(path.join(ROOT, "src/core/interleaf_reader.wasm"))) {
  copyFile("src/core/interleaf_reader.wasm", "interleaf_reader.wasm");
}
// Ensure packages/interleaf/interleaf_wasm.wasm exists in environments (e.g. Cloudflare Workers Builds)
// that hydrate src/core/interleaf_wasm.wasm from cli/leaf/interleaf_wasm.wasm.gz without running build:wasm.
const pkgWasmDest = path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm");
if (!fs.existsSync(pkgWasmDest) && fs.existsSync(path.join(ROOT, "src/core/interleaf_wasm.wasm"))) {
  fs.copyFileSync(path.join(ROOT, "src/core/interleaf_wasm.wasm"), pkgWasmDest);
}
copyFile("packages/interleaf/index.js", "interleaf-core.mjs");
copyFile("packages/interleaf/index.d.ts", "interleaf-core.d.ts");

// 1a. Copy self-hosted subsetted Variable WOFF2 fonts into public/fonts/ (clean stale fonts first)
const FONTS_SRC_DIR = path.join(ROOT, "src/assets/fonts");
const FONTS_OUT_DIR = path.join(PUBLIC, "fonts");
fs.rmSync(FONTS_OUT_DIR, { recursive: true, force: true });
if (fs.existsSync(FONTS_SRC_DIR)) {
  for (const name of fs.readdirSync(FONTS_SRC_DIR)) {
    if (!name.endsWith(".woff2")) continue;
    copyFile(`src/assets/fonts/${name}`, `fonts/${name}`);
  }
}

// 1b. Build static Interleaf Docs (/docs/*, .md mirrors, llms-full.txt, search.json)
const builtDocs = await buildDocs();

// 2. Compute exact SHA-256 digest for RFC / agentskills.io discovery 0.2.0
const digest = `sha256:${crypto.createHash("sha256").update(skillBytes).digest("hex")}`;

const agentSkillsIndex = {
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: [
    {
      name: "interleaf",
      type: "skill-md",
      description:
        "Author, validate, format, and query plain-text Bible study files (.leaf) using Interleaf (Part I v1.0-rc1). Covers strict human/AI/via provenance, 85-book v11n:eng refs, multi-line note: outlines, read logs, Strong's rules, and declarative queries.",
      url: "/.well-known/agent-skills/interleaf/SKILL.md",
      digest,
    },
  ],
};

ensureDir(path.join(PUBLIC, ".well-known/agent-skills"));
fs.writeFileSync(
  path.join(PUBLIC, ".well-known/agent-skills/index.json"),
  JSON.stringify(agentSkillsIndex, null, 2) + "\n",
);

// 3. Emit robots.txt (permissive, RFC 9309 absolute sitemap URL + disallow non-indexable routes)
const SITE_ORIGIN = (process.env.INTERLEAF_ORIGIN || "https://interleaf.bible").replace(/\/$/, "");
fs.writeFileSync(
  path.join(PUBLIC, "robots.txt"),
  [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /auth/",
    "Disallow: /oauth/",
    "Disallow: /ios/",
    "Disallow: /live/",
    "Disallow: /connect",
    "",
    `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
    "",
  ].join("\n"),
);

// 4. Emit openapi.json and canonical-only sitemap.xml (no non-HTML binaries, no duplicate /docs alias, no fake daily lastmod)
fs.writeFileSync(
  path.join(PUBLIC, "openapi.json"),
  JSON.stringify(buildOpenApiSpec(SITE_ORIGIN), null, 2) + "\n",
);
const pages = [
  "/",
  "/landing",
  "/ql",
  "/graph",
  ...builtDocs.slugs.map((s) => `/docs/${s}`),
  "/about",
  "/contact",
  "/privacy",
  "/llms.txt",
  "/openapi.json",
  "/SPEC.md",
  "/skills/interleaf/SKILL.md",
  "/examples/romans-8-study.leaf",
  "/examples/strongs-chesed.leaf",
];
const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.map((p) => `  <url>\n    <loc>${SITE_ORIGIN}${p}</loc>\n  </url>`),
  "</urlset>",
  "",
].join("\n");
fs.writeFileSync(path.join(PUBLIC, "sitemap.xml"), sitemap);

// 5. Emit lean, high-signal llms.txt
const llmsTxt = `# Interleaf

> Open-source, human-editable plain-text Bible study language (.leaf), zero-dependency Rust core, and calm book-style reader.

Interleaf stores a lifelong Bible study—highlights, cross-references, chains, multi-line outlines, completed reading logs, and Strong's marking rules—in one readable UTF-8 text file with strict structural human/AI blame.

## Documentation & Spec

- [Interleaf Overview (/landing)](/landing): Open plain-text \`.leaf\` format overview, live interactive workbench, zero-dependency Bible app SDKs (Swift, Kotlin, JS/WASM, Rust, Python, Go), Live Sync preview roadmap, Part I syntax anatomy, and live YouVersion/Logos/Obsidian converter
- [Interleaf Docs](/docs): Complete language, SDK, import/export, live sync preview, rules, query, CLI, and workflow documentation (append \`.md\` to any page or send \`Accept: text/markdown\`)
- [Add .leaf to Your App (/docs/automate/build-a-client)](/docs/automate/build-a-client): Primary Bible-app integration guide covering Part I (\`v1.0-rc1\`) \`.leaf\` import & export across SwiftPM \`InterleafCore\`, Android \`interleaf-android\`, npm \`interleaf\` WASM, Rust \`interleaf-core\`, Python \`interleaf-core\`, Go \`cli/leaf\`, pure-Blood \`dpshde/leaf-blood\`, and Git repos
- [Live Sync Preview (/docs/automate/live-sync)](/docs/automate/live-sync): Upcoming public cross-app live \`.leaf\` sync over \`/v1/leaf\` using OAuth 2.1 + PKCE or scoped user API keys (\`ETag\`/\`If-Match\`, \`interleaf-poke-v1\` WebSocket pokes)
- [Interactive QL & Library Workbench (/ql)](/ql): Live zero-auth web playground for Interleaf QL, Passage lookup, Greek/Hebrew Strong's Lexicon, Interlinear, canonical \`.leaf\` output, and shareable query URLs
- [Open Library & QL API (/docs/automate/library-api)](/docs/automate/library-api): Keyless HTTP & zero-auth \`/mcp/public\` guide for querying 54 commentary/patristic/creed/TSK packs, 31,086 BSB/KJV+Strong's verses, and 13,282 Greek/Hebrew lexicon entries
- [Interactive Tour (/docs/learn-in-y-minutes)](/docs/learn-in-y-minutes): Interactive tour of \`.leaf\` with a live editable \`<interleaf-passage>\`, Part I summary, and optional Part II query runner
- [Full Docs for LLMs (llms-full.txt)](/docs/llms-full.txt): Every documentation page concatenated into one plain-text Markdown file
- [Docs Search Index (search.json)](/docs/search.json): Structured section index (supports \`?q=<terms>\` filtering)
- [Homepage (Markdown mirror)](/index.md): Overview, quickstart, syntax example, and CLI usage
- [Formal Specification (Part I v1.0-rc1)](/SPEC.md): Complete Part I core grammar (85-book \`v11n: eng\`, strict \`by\`/\`via\`/\`verified\` provenance, \`W004\` forward-compatibility), Part II optional rules/queries/drafts, and all 25 diagnostic codes (\`E001\`–\`E019\`, \`W001\`–\`W007\`)
- [OpenAPI 3.1 Specification (/openapi.json)](/openapi.json): Machine-readable schema for \`/v1/leaf\`, Streamable HTTP \`/mcp\`, PATs, and stateless OAuth 2.1 discovery
- [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md): Ready-to-install agent skill for authoring and validating .leaf files
- [Agent Skills Discovery Index](/.well-known/agent-skills/index.json): Machine-readable skills index (agentskills.io 0.2.0) with SHA-256 digest

## Open API & MCP Access

- **Two-Layer Open Scripture Stack:** Pair stateless context & routing (\`https://route.bible/api/v1/*\`) with \`https://interleaf.bible\` (54-pack historical commentary QL, 13,282-entry Greek/Hebrew Strong's lexicon & interlinear, and portable \`.leaf\` memory).
- **Zero-Auth Public Read-Only MCP:** \`https://interleaf.bible/mcp/public\` (Streamable HTTP MCP 2025-06-18 — zero login; exposes \`library_catalog\`, \`library_passage\`, \`library_query\`, \`lexicon_lookup\`, \`interlinear_passage\`, and \`leaf_validate\`)
- **Hosted Authenticated Personal Vault MCP:** \`https://account.route.bible/mcp\` (RFC 9728 OAuth 2.1 + PKCE discovery at \`https://account.route.bible/.well-known/oauth-protected-resource\` and stateless DCR at \`https://account.route.bible/oauth/register\`, or Bearer PAT)
- **Offline / Local Stdio MCP:** \`interleaf -f study.leaf mcp\` (zero-account local \`.leaf\` file or remote \`/v1/leaf\` sync via the Go CLI)
- **MCP Registry Manifest:** \`io.github.dpshde/interleaf\` ([server.json](https://github.com/dpshde/interleaf/blob/main/server.json))
- **Public Single-Resource HTTP + WS API:** \`https://account.route.bible/v1/leaf\` (\`GET\`/\`HEAD\`/\`PATCH\`/\`PUT\`, \`ETag\`/\`304\`, \`?q=\` queries, \`interleaf-poke-v1\` WebSocket pokes, strict \`leaf:propose\` blame)

## Open .leaf Library & Datasets (54 Packs, 0 Errors)

- **GitHub Repository & Release Tarballs:** [dpshde/interleaf-library](https://github.com/dpshde/interleaf-library) (54 open-licensed packs, 1,045 canonical UTF-8 \`.leaf\` files, 335,253 notes, 408,022 cross-references including complete 66-book TSK / OpenBible.info graph, 8,631 chains, plus 46 Public Domain / CC0 packs covering Spurgeon *Treasury of David*, Haydock 77-book Catholic Commentary, Barnes NT, 59 Early Church Fathers Citations, 17-book Chrysostom NT Homilies, complete 39-book Rashi, Classic Hymns, Catechism & CCC Index, Matthew Henry, Calvin, Wesley, Aquinas *Catena Aurea*, Luther, Geneva 1599, Keil & Delitzsch, Jamieson-Fausset-Brown, and Ecumenical/Reformed/Anglican/Lutheran/Baptist creeds)
- **Hugging Face Datasets (Parquet + raw \`.leaf\`):** [dpshade22/open-bible-commentaries](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) (\`load_dataset("dpshade22/open-bible-commentaries", "notes" | "xrefs" | "chains")\` with \`public_domain\` filter and \`leaf_path\`/\`leaf_line\` back-pointers)
- **Live Edge Catalog (Brotli-11 / Gzip-9):** \`https://interleaf.bible/library/catalog.json\`
- **Public Library, Original-Language & Full Interleaf QL API (zero auth, edge-cached, rate-limited):**
  - \`GET https://interleaf.bible/v1/library/catalog\` — list all 54 packs, categories, licenses, chapter index count, and query limits
  - \`GET https://interleaf.bible/v1/library/passage/{ref}\` — merged notes, xrefs, and chains across all matching packs for any OSIS or human reference (e.g. \`/v1/library/passage/ROM.8.28?format=leaf|json&packs=john-calvin,tsk\`)
  - \`GET https://interleaf.bible/v1/library/query\` — **Open Scripture Study QL** via single-source Rust WASM across all 31,086 BSB/KJV+Strong's verses and all 54 open \`.leaf\` packs (returned as JSON or canonical \`.leaf\`)
  - \`GET https://interleaf.bible/v1/library/lexicon/{code}\` & \`?q=grace&lang=greek|hebrew\` — 13,282 OpenScriptures Greek & Hebrew Strong's definitions, lemmas, transliterations, BSB occurrence counts, and sample verses
  - \`GET https://interleaf.bible/v1/library/interlinear/{ref}\` — CC0 BSB + KJV text with word-level aligned Greek/Hebrew Strong's tokens (also mirrored at \`https://route.bible/api/v1/lexicon\` and \`/api/v1/interlinear\`)

## Interleaf QL: Open Study Layer for Scripture

Use Interleaf QL (\`GET https://interleaf.bible/v1/library/query\` or MCP \`library_query\`) as the default structured query language for Scripture and historical commentary:

1. **Greek/Hebrew Strong's verse search:** \`verses where ref in ROM.8 and strongs = G4151\`
2. **Whole-Bible lexical distribution:** \`verses where strongs = H2617 and testament = OT group by book\`
3. **Multi-century passage commentary:** \`notes where ref in ROM.8 and text contains "adoption" group by by\`
4. **Whole-Bible OT-in-NT quotations:** \`xrefs where NT -> OT and rel = quotes limit 50\`
5. **Whole-Bible doctrinal & topical chains:** \`chains where links in ISA.53 limit 25\`
6. **Whole-Bible author search:** \`notes where by = source:augustine* and text contains "grace" limit 25\`

**Grammar & \`E016\` Hints:** \`<target> [where <expr>] [group by <field>] [order by <field>] [limit <n>]\` — targets: \`verses | chapters | notes | xrefs | chains | marks | reads | artifacts\`; fields: \`ref | links | book | testament | section | by | actor | tag | rel | strongs | word | entity | text | text[KJV] | file\`; use uppercase 3-letter USFM codes (\`ROM.8\`, \`PSA.23\`, \`1CO.15\`), \`#tag\` prefixes, and \`source:<id>\` / \`human:<id>\` / \`ai:<model>\` actors.

## Trust & Project Pages

- [About Interleaf](/about): Project background, design philosophy, open-source architecture, and maintainer details
- [Contact & Support](/contact): How to reach DPS Labs, report bugs, propose spec changes, or contribute conformance vectors
- [Privacy Policy](/privacy): Local-first data handling, zero accounts, zero tracking cookies, and Cloudflare edge asset serving

## Conformance, Grammar & Examples

- [Conformance Test Vectors (v0.1)](/vectors/v0.1.json): Multi-client test suite covering refs, cross-chapter spans, strict blame, multi-line notes, read logs, and queries
- [Standalone WASM Engine (interleaf_wasm.wasm)](/interleaf_wasm.wasm): Zero-dependency Rust core compiled to WASM for offline clients
- [Zero-Dependency JS/TS Wrapper (interleaf-core.mjs)](/interleaf-core.mjs): Single-file ESM wrapper (mirrors \`packages/interleaf\`, with TypeScript definitions at [\`/interleaf-core.d.ts\`](/interleaf-core.d.ts)) over \`interleaf_wasm.wasm\`
- [Pure-Blood Part I Library (dpshde/leaf-blood)](https://github.com/dpshde/leaf-blood): Zero-capability (\`caps: []\`), \`0 std.Unsafe\` Blood library (\`packages/blood\`, native + \`wasm32\`), differential-verified byte-for-byte against Rust \`interleaf-core\`
- [Embeddable Reading Widget (/docs/automate/embed)](/docs/automate/embed): Thin consumer Web Component (\`packages/interleaf-embed\`, \`<interleaf-passage>\`) pairing \`interleaf\` WASM with \`@faith-tools/bible-sdk\`
- [Capture & Convert (/docs/workflows/capture)](/docs/workflows/capture): Draft containers (\`::: ... :::\`), offline \`v6-Det\` Convert (\`interleaf convert\`), and Interleaf Capture (\`capture.interleaf.bible\`) for voice, handwritten margins, Supernote, and reMarkable with cryptographic 0-byte-mutation proofs
- [Migration & Exit Guides](/docs/workflows/importing): Step-by-step plain-text export guides for [YouVersion](/docs/workflows/export-youversion), [Logos](/docs/workflows/export-logos), and [Obsidian](/docs/workflows/obsidian), plus the [Study Garden GitHub Template](https://github.com/dpshde/interleaf-study-garden)
- [TextMate Syntax Grammar](/editors/interleaf.tmLanguage.json): Syntax highlighting for VS Code, Shiki, and Obsidian
- [Example: Romans 8 Study](/examples/romans-8-study.leaf): Mixed human, AI-proposed, and TSK annotations with cross-chapter pericope, chain, Strong's rule, and read log
- [Example: Strong's Chesed Study](/examples/strongs-chesed.leaf): Cross-translation Strong's inductive layers (BSB & KJV)
- [GitHub Repository](https://github.com/dpshde/interleaf): Open-source TypeScript + zero-dependency Rust core and Effect UI app
- [XML Sitemap](/sitemap.xml): Canonical list of published pages and artifacts
`;
fs.writeFileSync(path.join(PUBLIC, "llms.txt"), llmsTxt);

// 6. Emit full Markdown mirror of homepage (/index.md)
const indexMd = `---
title: "Interleaf | Plain-Text Bible Study Language & Reader"
description: "Open-source, human-editable plain-text Bible study language (.leaf) with a zero-dependency Rust core, Strong's rules, strict human/AI attribution, and a calm book-style reader."
spec: "/SPEC.md"
skill: "/skills/interleaf/SKILL.md"
llms: "/llms.txt"
---

# Interleaf

**An open-source, human-editable plain-text Bible study language (\`.leaf\`), zero-dependency Rust core, and calm book-style reader.**

An entire 50-year lifelong Bible study—highlights (\`mark\`), cross-references (\`xref\`), multi-line outlines (\`note:\`), completed reading logs (\`read\`), ordered chains (\`chain\`), and Strong's rules (\`rule\`)—fits cleanly in one readable UTF-8 text file (~2–3 MB).

## Install the Global Agent Skill

\`\`\`bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
\`\`\`

## Example (\`.leaf\`)

\`\`\`interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-15

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026"]

@ROM.8.1-2
  mark blue "no condemnation" #justification
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631 katakrima) answers [[ROM.5.16]].

@ISA.52.13-53.12
  note: #servant
    The Fourth Servant Song spans across the chapter break.

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
\`\`\`

## Strict Human–AI Blame

* Every file MUST declare \`by <actor>\` (\`human:<id>\`, \`source:<id>\`, \`group:<id>\`, \`ai:<model>\`, \`tool:<id>\`), with optional \`via <actor>\` mediation.
* \`by ai:*\`, \`by tool:*\`, \`via ai:*\`, and \`via tool:*\` artifacts are **always** \`proposed\` until a human stamps \`verified human:<id> YYYY-MM-DD\`—preserving original authorship and mediation attribution forever.
* Attempting \`status verified\` on an unverified \`ai:*\`/\`tool:*\` actor or mediator fails validation (\`E003\`).

## CLI, TUI & MCP Access

Prebuilt binary via **mise** (SHA-256 verified):

\`\`\`bash
mise use -g github:dpshde/interleaf@latest
\`\`\`

Via **shell installer** (SHA-256 verified):

\`\`\`bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh
\`\`\`

Or build from source with Go (\`CGO_ENABLED=0\`):

\`\`\`bash
CGO_ENABLED=0 go install github.com/dpshde/interleaf/cli/cmd/interleaf@latest
\`\`\`

\`\`\`bash
interleaf study.leaf                # interactive TUI (100% offline)
interleaf -f study.leaf mcp         # stdio MCP server against local .leaf

# Hosted Streamable HTTP MCP: https://account.route.bible/mcp
# OpenAPI 3.1.0 schema:       https://account.route.bible/openapi.json

# Validation, formatting, queries, imports/exports, and benchmark (same single binary)
interleaf check examples/romans-8-study.leaf
interleaf query examples/romans-8-study.leaf 'artifacts where by = ai:* and verified = none' --json
interleaf bench
\`\`\`

## Canonical Resources

* [Interleaf Overview (/landing)](/landing)
* [Interactive QL & Library Workbench (/ql)](/ql)
* [Add \`.leaf\` to Your App (SDKs)](/docs/automate/build-a-client)
* [Live Sync Preview (OAuth & API Keys)](/docs/automate/live-sync)
* [The \`.leaf\` File Format](/docs/what-is-interleaf)
* [Interleaf Documentation](/docs)
* [Interactive Tour](/docs/learn-in-y-minutes)
* [Full Docs for LLMs (llms-full.txt)](/docs/llms-full.txt)
* [OpenAPI 3.1 Specification (/openapi.json)](/openapi.json)
* [Formal Specification (SPEC.md)](/SPEC.md)
* [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md)
* [Agent Skills Discovery Index](/.well-known/agent-skills/index.json)
* [llms.txt](/llms.txt)
* [Conformance Test Vectors (v0.1)](/vectors/v0.1.json)
* [TextMate Grammar](/editors/interleaf.tmLanguage.json)
* [GitHub Repository](https://github.com/dpshde/interleaf)
`;
fs.writeFileSync(path.join(PUBLIC, "index.md"), indexMd);

// 6b. Emit real Trust Anchor pages (/about, /contact, /privacy) in both HTML and Markdown
function renderTrustHtml({ slug, title, description, bodyHtml }) {
  const canonical = `${SITE_ORIGIN}/${slug}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title} | Interleaf (.leaf)</title>
    <meta name="description" content="${description}" />
    <meta property="og:site_name" content="Interleaf" />
    <meta property="og:title" content="${title} | Interleaf (.leaf)" />
    <meta property="og:description" content="${description}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:image" content="${SITE_ORIGIN}/og.png" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Interleaf — Digital notes you can pass on. Plain-text .leaf Bible study format." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title} | Interleaf (.leaf)" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${SITE_ORIGIN}/og.png" />
    <meta name="twitter:image:alt" content="Interleaf — Digital notes you can pass on. Plain-text .leaf Bible study format." />
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content="#fdfcf9" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#1b1a18" media="(prefers-color-scheme: dark)" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=9i" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=9i" />
    <link rel="shortcut icon" href="/favicon.ico?v=9i" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=9i" />
    <link rel="canonical" href="${canonical}" />
    <link rel="alternate" type="text/markdown" href="/${slug}.md" title="Markdown mirror" />
    <style>
      body { margin: 0; background: #fdfcf9; color: #18181a; font-family: Georgia, "Times New Roman", serif; line-height: 1.75; }
      main { max-width: 680px; margin: 0 auto; padding: 36px 24px 80px; }
      header { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; margin-bottom: 32px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 13.5px; }
      header a { color: #5c5851; text-decoration: none; font-weight: 600; display: inline-flex; align-items: center; gap: 8px; }
      header a:hover, header a.active { color: #c33d29; }
      .trust-mark { width: 20px; height: 20px; display: inline-grid; place-items: center; flex-shrink: 0; }
      h1 { font-size: 34px; font-weight: 500; margin: 0 0 16px; letter-spacing: -0.02em; }
      h2 { font-size: 20px; font-weight: 600; margin: 28px 0 10px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
      p, li { font-size: 18px; color: #2d2925; }
      a { color: #9d2b1b; text-decoration: none; font-weight: 500; }
      a:hover { color: #c33d29; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88em; background: #f4f4f2; padding: 1px 5px; border-radius: 4px; }
      footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid rgba(26,26,26,0.13); font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 13px; color: #5c5851; display: flex; gap: 16px; flex-wrap: wrap; }
    </style>
  </head>
  <body>
    <main>
      <header>
        <a href="/"><span class="trust-mark" aria-hidden="true"><svg viewBox="0 0 100 100" width="20" height="20" fill="none"><rect width="100" height="100" rx="22" fill="#F8F6E7"/><g transform="translate(-0.34 0.15) rotate(14 50 50)"><path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"/><defs><clipPath id="il-trust-nib"><path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"/></clipPath></defs><g clip-path="url(#il-trust-nib)"><polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"/><polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"/><polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"/><polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"/><g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)"><path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"/></g><polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"/></g></g><rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5"/></svg></span>Interleaf Reader</a>
        <a href="/landing">Overview</a>
        <a href="/docs">Docs</a>
        <a href="/about"${slug === "about" ? ' class="active"' : ""}>About</a>
        <a href="/contact"${slug === "contact" ? ' class="active"' : ""}>Contact</a>
        <a href="/privacy"${slug === "privacy" ? ' class="active"' : ""}>Privacy</a>
        <a href="/SPEC.md">SPEC.md</a>
      </header>
      ${bodyHtml}
      <footer>
        <span>Interleaf · MIT Open Source · DPS Labs</span>
        <a href="/llms.txt">llms.txt</a>
        <a href="/sitemap.xml">sitemap.xml</a>
        <a href="https://github.com/dpshde/interleaf">GitHub</a>
      </footer>
    </main>
  </body>
</html>
`;
}

const TRUST_PAGES = [
  {
    slug: "about",
    title: "About Interleaf",
    description:
      "About Interleaf: an open-source, human-editable plain-text Bible study language (.leaf), zero-dependency Rust core, and calm book-style reader by DPS Labs.",
    md: `# About Interleaf

Interleaf is an open-source, plain-text Bible study artifacts language (\`.leaf\`), a zero-dependency Rust core (\`interleaf-core\`), and a calm book-style web reader built with Effect UI by Dylan Shade at DPS Labs.

## Why Interleaf Exists

Readers and pastors pour decades into Bible highlights, margin notes, cross-reference chains, and reading logs—yet most study software traps that work inside proprietary databases or cloud subscriptions. Interleaf takes inspiration from historic interleaved Bibles (blank study pages bound between printed Scripture pages) and durable plain-text tools: an entire 50-year Bible study fits cleanly in one readable, git-friendly UTF-8 text file (~2–3 MB).

## Core Principles

- **Plain text that outlives every app:** Highlights (\`mark\`), cross-references (\`xref\`), multi-line outlines (\`note:\`), completed reading logs (\`read\`), chains (\`chain\`), and declarative Strong's rules (\`rule\`) remain legible in any text editor decades from now.
- **Structurally strict human–AI blame:** Every file requires a \`by <actor>\` header. AI-authored artifacts (\`ai:*\`) are always \`proposed\` until a human explicitly stamps \`verified human:<id> YYYY-MM-DD\`, preserving original provenance forever.
- **Multi-client conformance:** Any reader, mobile app, CLI, Obsidian plugin, or MCP server can implement Part I (\`v1.0-rc1\`) of \`SPEC.md\` and verify parity against \`/vectors/v0.1.json\`.
- **Zero-dependency core:** The Rust library (\`interleaf-core\`) and WASM/FFI bridges embed the canonical 85-book \`v11n: eng\` verse-bound table with zero external crate dependencies.

## Maintainer & License

Interleaf is created and maintained by Dylan Shade (DPS Labs) in Louisville, Kentucky, and released under the MIT License at https://github.com/dpshde/interleaf.
`,
    bodyHtml: `<h1>About Interleaf</h1>
      <p><strong>Interleaf</strong> is an open-source, plain-text Bible study artifacts language (<code>.leaf</code>), a zero-dependency Rust core (<code>interleaf-core</code>), and a calm book-style web reader built with Effect UI by Dylan Shade at <strong>DPS Labs</strong>.</p>
      <h2>Why Interleaf Exists</h2>
      <p>Readers and pastors pour decades into Bible highlights, margin notes, cross-reference chains, and reading logs—yet most study software traps that work inside proprietary databases or cloud subscriptions. Interleaf draws inspiration from historic interleaved Bibles (blank study pages bound between printed Scripture pages) and durable plain-text tools: an entire 50-year Bible study fits cleanly in one readable, git-friendly UTF-8 text file (~2–3 MB).</p>
      <h2>Core Principles</h2>
      <ul>
        <li><strong>Plain text that outlives every app:</strong> Highlights (<code>mark</code>), cross-references (<code>xref</code>), multi-line outlines (<code>note:</code>), completed reading logs (<code>read</code>), ordered chains (<code>chain</code>), and declarative Strong's rules (<code>rule</code>) remain legible in any plain-text viewer decades from now.</li>
        <li><strong>Structurally strict human–AI blame:</strong> Every file requires a top-level <code>by &lt;actor&gt;</code> header. AI-authored items (<code>ai:*</code>) are always <code>proposed</code> until a human stamps <code>verified human:&lt;id&gt; YYYY-MM-DD</code>, preserving original provenance forever.</li>
        <li><strong>Multi-client conformance:</strong> Any Bible reader, mobile app, CLI, Obsidian plugin, or MCP server can implement <a href="/SPEC.md">SPEC.md</a> (Part I <code>v1.0-rc1</code>) and verify exact parity against <a href="/vectors/v0.1.json">vectors/v0.1.json</a>.</li>
        <li><strong>Zero-dependency core:</strong> The Rust library (<code>interleaf-core</code>) and WASM/FFI bridges embed the canonical 85-book <code>v11n: eng</code> verse-bound table with zero third-party crate dependencies.</li>
      </ul>
      <h2>Maintainer &amp; Open-Source License</h2>
      <p>Interleaf is created and maintained by Dylan Shade (DPS Labs) in Louisville, Kentucky, USA, and published under the MIT License at <a href="https://github.com/dpshde/interleaf">github.com/dpshde/interleaf</a>.</p>`,
  },
  {
    slug: "contact",
    title: "Contact & Support",
    description:
      "Contact DPS Labs regarding Interleaf (.leaf), report parser or specification bugs, contribute conformance vectors, or ask integration questions.",
    md: `# Contact & Support

Interleaf is an open-source project maintained by Dylan Shade at DPS Labs (Louisville, KY, USA). We welcome bug reports, specification feedback, multi-client implementation questions, and conformance vector contributions.

## Direct Contact

- **Email:** dpshde@gmail.com (general inquiries, integration questions, and security reports)
- **GitHub Issues:** https://github.com/dpshde/interleaf/issues (bug reports, parser edge cases, and diagnostic feedback)
- **GitHub Repository:** https://github.com/dpshde/interleaf (source code, pull requests, and Part I \`v1.0-rc1\` spec discussions)

## Contributing to the Interleaf Specification

If you are building a client, editor extension, or importer for \`.leaf\` files:

1. Review the formal Part I (\`v1.0-rc1\`) grammar and diagnostic codes at \`/SPEC.md\`.
2. Run your implementation against \`/vectors/v0.1.json\` to verify canonical reference normalization, cross-chapter pericopes, multi-line \`note:\` blocks, strict blame enforcement, and query semantics.
3. Open a GitHub issue or email \`dpshde@gmail.com\` with any ambiguous edge case—we add confirmed edge cases directly to \`vectors/v0.1.json\` so all clients stay in sync.

## Security & Responsible Disclosure

If you discover a security issue in the web reader, CLI, or parser (such as XSS, ReDoS, or injection flaws), please email \`dpshde@gmail.com\` with reproduction details before opening a public issue.
`,
    bodyHtml: `<h1>Contact &amp; Support</h1>
      <p>Interleaf is an open-source project maintained by Dylan Shade at <strong>DPS Labs</strong> (Louisville, KY, USA). We welcome bug reports, specification feedback, multi-client implementation questions, and conformance vector contributions.</p>
      <h2>Direct Contact Channels</h2>
      <ul>
        <li><strong>Email:</strong> <a href="mailto:dpshde@gmail.com">dpshde@gmail.com</a> — general inquiries, client integration questions, and security disclosures.</li>
        <li><strong>GitHub Issues:</strong> <a href="https://github.com/dpshde/interleaf/issues">github.com/dpshde/interleaf/issues</a> — parser bugs, query edge cases, and feature discussions.</li>
        <li><strong>Source Repository:</strong> <a href="https://github.com/dpshde/interleaf">github.com/dpshde/interleaf</a> — pull requests, Rust core, TextMate grammar, and agent skill.</li>
      </ul>
      <h2>Client &amp; Spec Contributions</h2>
      <p>If you are building a Bible reader, Obsidian plugin, MCP server, or converter that reads or writes <code>.leaf</code> files, start with <a href="/SPEC.md">SPEC.md</a> and validate against <a href="/vectors/v0.1.json">vectors/v0.1.json</a>. If you uncover an ambiguity between implementations, send a minimal reproducer via GitHub or email so we can lock it into the shared conformance suite.</p>
      <h2>Security &amp; Responsible Disclosure</h2>
      <p>Please report potential security issues (such as XSS, ReDoS in regex queries, or malformed input crashes) privately to <a href="mailto:dpshde@gmail.com">dpshde@gmail.com</a> with reproduction steps before publishing publicly.</p>`,
  },
  {
    slug: "privacy",
    title: "Privacy Policy",
    description:
      "Interleaf Privacy Policy: local-first Bible study storage in IndexedDB and plain-text .leaf files, optional route.bible live sync and automatic GitHub backup, self-hosted fonts, and zero tracking.",
    md: `# Privacy Policy

Effective date: December 19, 2026

Interleaf (operated by DPS Labs at \`https://interleaf.bible\`) is built as a local-first Bible study tool. Your highlights, margin notes, cross-references, and reading logs belong to you in plain UTF-8 \`.leaf\` text.

## 1. Local-First Data Storage (Default, Zero Account)

- **No account required:** You can read, highlight, write notes, query, import, and export locally in the web reader, Graph View, iOS app, and \`leaf\` CLI without creating an account.
- **Browser-local vault:** By default, everything you study is stored locally in your browser's content-addressed \`IndexedDB\` database (\`interleaf-vault\`) alongside a lightweight \`localStorage\` boot mirror (\`interleaf.workspace.v1\`). Nothing leaves your device unless you choose to sign in or connect an integration.
- **Portable plain-text, Markdown, Obsidian & Git export:** Export your entire study at any time as plain-text \`.leaf\`, Markdown (\`.md\`), an Obsidian vault folder (synced locally on disk with zero servers), or a standard Git \`.bundle\` repository, and clear local storage whenever you choose.

## 2. Optional \`route.bible\` Live Sync & Automatic GitHub Backup

- **Optional live sync (\`UserLeafDO\`):** If you explicitly sign in with a \`route.bible\` account (passkey, Google, or email code via \`selah-vault-auth\`), your canonical \`.leaf\` document and hashed session/OAuth/PAT tokens are stored in a dedicated per-user SQLite Durable Object (\`UserLeafDO\`) on Cloudflare Workers so your study stays live across \`route.bible\`, Interleaf Web, iOS, CLI, and authorized MCP clients. You can revoke any token or delete your account and Durable Object permanently from Settings (\`DELETE /api/me/account\`).
- **Optional one-way GitHub backup:** Signed-in users may optionally connect a GitHub repository via the Interleaf GitHub App (scoped to \`Contents: Read and write\` on chosen repositories). Refresh/access tokens are encrypted at rest inside your \`UserLeafDO\` so background Durable Object alarms can push automatic canonical \`.leaf\` commits to your repository. Disconnecting immediately clears the stored GitHub credentials.
- **Stateless YouVersion import:** If you use one-click YouVersion import, our Worker performs a stateless OAuth 2.0 PKCE exchange and reads your highlights/notes solely to stream them to your client (\`Cache-Control: no-store\`); YouVersion tokens and imported data are never saved to a server database.

## 3. Cookies, Fonts, Analytics & Tracking

- Interleaf sets **no tracking cookies**, loads **no advertising networks**, and runs **no behavioral analytics scripts**.
- Typography is **100% self-hosted** from \`/fonts/\` (zero third-party Google Fonts requests on Reader, Landing, and Docs).

## 4. Infrastructure & Server Logs

Interleaf's static website, OAuth endpoints, \`/v1/leaf\`, and \`/mcp\` run on Cloudflare Workers. Like any public web service, Cloudflare processes transient network metadata (such as IP address, HTTP method, requested path, and user agent) strictly to route requests and prevent abuse. We do not sell, rent, or share user data with third parties.

## 5. Contact

If you have questions about this privacy policy, email Dylan Shade at \`dpshde@gmail.com\` or audit the full open-source code at https://github.com/dpshde/interleaf.
`,
    bodyHtml: `<h1>Privacy Policy</h1>
      <p><em>Effective date: December 19, 2026</em></p>
      <p>Interleaf (operated by <strong>DPS Labs</strong> at <code>https://interleaf.bible</code>) is built as a local-first Bible study tool. Your highlights, margin notes, cross-references, and reading logs belong to you in plain UTF-8 <code>.leaf</code> text.</p>
      <h2>1. Local-First Data Storage (Default, Zero Account)</h2>
      <ul>
        <li><strong>No account required:</strong> You can read, highlight, write notes, query, import, and export locally in the web reader, Graph View, iOS app, and <code>leaf</code> CLI without creating an account.</li>
        <li><strong>Browser-local vault:</strong> Everything you study is stored locally in your browser's content-addressed <code>IndexedDB</code> database (<code>interleaf-vault</code>) with a lightweight <code>localStorage</code> boot mirror (<code>interleaf.workspace.v1</code>). Nothing leaves your device unless you sign in or connect an integration.</li>
        <li><strong>Zero lock-in export &amp; local folder sync:</strong> Export your study at any time as plain-text <code>.leaf</code>, Markdown (<code>.md</code>), an Obsidian vault folder (synced directly on disk with zero accounts), or a standard Git <code>.bundle</code> repository, and clear local storage whenever you wish.</li>
      </ul>
      <h2>2. Optional <code>route.bible</code> Live Sync &amp; Automatic GitHub Backup</h2>
      <ul>
        <li><strong>Optional live sync (<code>UserLeafDO</code>):</strong> If you sign in with a <code>route.bible</code> account (passkey, Google, or email code), your canonical <code>.leaf</code> file and hashed OAuth/PAT tokens are stored in a dedicated per-user SQLite Durable Object (<code>UserLeafDO</code>) so your study syncs live across <code>route.bible</code>, Interleaf Web, iOS, CLI, and authorized MCP clients. You can revoke any token or permanently delete your account and Durable Object from Settings.</li>
        <li><strong>Optional one-way GitHub backup:</strong> Signed-in users may optionally authorize the Interleaf GitHub App (<code>Contents: Read and write</code> on chosen repositories). Encrypted credentials are held in your <code>UserLeafDO</code> solely to push automatic canonical <code>.leaf</code> backup commits via Durable Object alarms, and are erased immediately when you disconnect.</li>
        <li><strong>Stateless YouVersion import:</strong> Optional YouVersion OAuth import runs statelessly (<code>Cache-Control: no-store</code>) to hand off your highlights/notes directly to your browser or app without saving YouVersion tokens on our servers.</li>
      </ul>
      <h2>3. Cookies, Fonts, Analytics &amp; Tracking</h2>
      <p>Interleaf sets <strong>zero tracking cookies</strong>, loads <strong>zero advertising pixels</strong>, and runs <strong>zero third-party behavioral analytics</strong>. Typography is <strong>100% self-hosted</strong> from <code>/fonts/</code> with no third-party font tracking.</p>
      <h2>4. Hosting &amp; Transient Edge Metadata</h2>
      <p>Interleaf's static site, OAuth endpoints, <code>/v1/leaf</code>, and <code>/mcp</code> run on Cloudflare Workers. As with any public web host, Cloudflare processes standard transient HTTP request metadata (IP address, path, status code, user agent) strictly to deliver assets and defend against abuse. We do not sell, rent, or broker visitor data.</p>
      <h2>5. Contact</h2>
      <p>Questions about this policy can be sent to <a href="mailto:dpshde@gmail.com">dpshde@gmail.com</a>, and the entire application source can be audited at <a href="https://github.com/dpshde/interleaf">github.com/dpshde/interleaf</a>.</p>`,
  },
];

for (const tp of TRUST_PAGES) {
  ensureDir(path.join(PUBLIC, tp.slug));
  fs.writeFileSync(path.join(PUBLIC, tp.slug, "index.html"), renderTrustHtml(tp));
  fs.writeFileSync(path.join(PUBLIC, `${tp.slug}.md`), tp.md);
}

// 7. Emit Interleaf 9I nib favicon (/favicon.svg) and clean up unused legacy /og.svg
fs.rmSync(path.join(PUBLIC, "og.svg"), { force: true });

fs.writeFileSync(
  path.join(PUBLIC, "favicon.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none">
  <rect width="100" height="100" rx="22" fill="#F8F6E7" />
  <g transform="translate(-0.34 0.15) rotate(14 50 50)">
    <path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18" />
    <defs>
      <clipPath id="il-favicon-nib">
        <path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z" />
      </clipPath>
    </defs>
    <g clip-path="url(#il-favicon-nib)">
      <polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29" />
      <polygon points="50,20 85,20 85,63.5 50,69" fill="#942818" />
      <polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E" />
      <polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3" />
      <g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)">
        <path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7" />
      </g>
      <polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7" />
    </g>
  </g>
  <rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.25" fill="none" stroke="rgba(26,26,26,0.12)" stroke-width="1.5" />
</svg>\n`,
);

// 9. Emit compact per-book BSB JSON shards (instant ~25ms chapter paint before full ILPK pack finishes)
// and remove redundant legacy full-corpus JSON monoliths/shards now replaced by Brotli-11 ILPK.
const DATA_DIR = path.join(PUBLIC, "data");
const BSB_BOOKS_DIR = path.join(DATA_DIR, "bsb");
ensureDir(BSB_BOOKS_DIR);
fs.rmSync(path.join(DATA_DIR, "kjv"), { recursive: true, force: true });
fs.rmSync(path.join(DATA_DIR, "strongs"), { recursive: true, force: true });
fs.rmSync(path.join(DATA_DIR, "corpus-bsb.json"), { force: true });
fs.rmSync(path.join(DATA_DIR, "corpus-kjv.json"), { force: true });
fs.rmSync(path.join(DATA_DIR, "strongs-lexicon.json"), { force: true });
fs.rmSync(path.join(DATA_DIR, "strongs-align.json"), { force: true });
const corpusRaw = fs.readFileSync(path.join(ROOT, "src/data/corpus.json"), "utf8");
const strongsLexiconPath = path.join(ROOT, "src/data/strongs-lexicon.json");
const strongsLexiconRaw = fs.existsSync(strongsLexiconPath)
  ? fs.readFileSync(strongsLexiconPath, "utf8")
  : "";
const xrefsTskPath = path.join(ROOT, "src/data/xrefs-tsk.tsv.gz");
const xrefsTskRaw = fs.existsSync(xrefsTskPath) ? fs.readFileSync(xrefsTskPath) : Buffer.alloc(0);
const corpusVersion = crypto
  .createHash("sha256")
  .update(corpusRaw)
  .update(strongsLexiconRaw)
  .update(xrefsTskRaw)
  .digest("hex")
  .slice(0, 10);
const fullCorpus = JSON.parse(corpusRaw);
const normalizeVerse = (v) => {
  if (Array.isArray(v)) {
    const [ref, bsb, kjv, entities, strongs] = v;
    const [book, chStr] = ref.split(".");
    return { ref, book, chapter: Number(chStr), bsb, kjv, entities, strongs };
  }
  return {
    ref: v.ref,
    book: v.book,
    chapter: v.chapter,
    bsb: v.text.BSB,
    kjv: v.text.KJV,
    entities: v.entities,
    strongs: v.strongs,
  };
};
const toBsbTuple = (v) => {
  const row = [v.ref, v.bsb];
  const ents = v.entities && v.entities.length > 0 ? v.entities : null;
  const strs = v.strongs && v.strongs.length > 0 ? v.strongs : null;
  if (ents || strs) row.push(ents ?? []);
  if (strs) row.push(strs);
  return row;
};
const seedVerses = [];
const bsbByBook = new Map();
for (const rawV of fullCorpus.verses) {
  const v = normalizeVerse(rawV);
  const tuple = toBsbTuple(v);
  let bookList = bsbByBook.get(v.book);
  if (!bookList) {
    bookList = [];
    bsbByBook.set(v.book, bookList);
  }
  bookList.push(tuple);
  if (v.book === "ROM" && v.chapter === 8) seedVerses.push(tuple);
}
const seedLayout = fullCorpus.chapterLayout?.["ROM.8"] ? { "ROM.8": fullCorpus.chapterLayout["ROM.8"] } : {};
const layoutByBook = new Map();
for (const [k, blocks] of Object.entries(fullCorpus.chapterLayout ?? {})) {
  const bk = k.split(".")[0];
  let bm = layoutByBook.get(bk);
  if (!bm) {
    bm = {};
    layoutByBook.set(bk, bm);
  }
  bm[k] = blocks;
}
const allHeadings = fullCorpus.chapterHeadings ?? {};
const headingsByBook = new Map();
for (const [k, hs] of Object.entries(allHeadings)) {
  const bk = k.split(".")[0];
  let bm = headingsByBook.get(bk);
  if (!bm) {
    bm = {};
    headingsByBook.set(bk, bm);
  }
  bm[k] = hs;
}
const strongsAlignPath = path.join(ROOT, "src/data/strongs-align.json");
const strongsAlign = fs.existsSync(strongsAlignPath)
  ? JSON.parse(fs.readFileSync(strongsAlignPath, "utf8"))
  : null;
const strongsLexiconData = strongsLexiconRaw ? JSON.parse(strongsLexiconRaw) : null;
const seedStrongsWords = {};
let seedLexicon = fullCorpus.strongsLexicon;
const strongsAlignByBook = new Map();
if (strongsAlign) {
  const rom8Codes = new Set(fullCorpus.strongsLexicon.map((s) => s.code));
  for (const [ref, pairs] of Object.entries(strongsAlign.verses ?? {})) {
    const book = ref.split(".")[0];
    let bookMap = strongsAlignByBook.get(book);
    if (!bookMap) {
      bookMap = {};
      strongsAlignByBook.set(book, bookMap);
    }
    bookMap[ref] = pairs;
    if (ref.startsWith("ROM.8.")) {
      seedStrongsWords[ref] = pairs;
      for (const [, code] of pairs) rom8Codes.add(code);
    }
  }
  const lexRows = strongsLexiconData?.lexicon ?? strongsAlign.lexicon ?? [];
  const lexMap = new Map(
    lexRows.map(([code, lemma, translit, gloss, definition, derivation]) => {
      const item = { code, lemma, translit, gloss };
      if (definition) item.definition = definition;
      if (derivation) item.derivation = derivation;
      return [code, item];
    }),
  );
  for (const entry of fullCorpus.strongsLexicon) {
    if (!lexMap.has(entry.code)) lexMap.set(entry.code, entry);
  }
  // Include direct root Strong's codes referenced by seed entries so root links work on frame 1.
  for (const c of Array.from(rom8Codes)) {
    const entry = lexMap.get(c);
    if (!entry?.derivation) continue;
    for (const m of entry.derivation.matchAll(/\b([GH])0*(\d+)\b/gi)) {
      rom8Codes.add(`${m[1].toUpperCase()}${Number(m[2])}`);
    }
  }
  seedLexicon = Array.from(rom8Codes)
    .map((c) => lexMap.get(c))
    .filter(Boolean);
}
const seedJsonPath = path.join(ROOT, "src/data/corpus-seed.json");
const nextSeedJson = JSON.stringify({
  corpusVersion,
  strongsLexicon: seedLexicon,
  strongsWords: seedStrongsWords,
  chapterLayout: seedLayout,
  verses: seedVerses,
});
if (!fs.existsSync(seedJsonPath) || fs.readFileSync(seedJsonPath, "utf8") !== nextSeedJson) {
  fs.writeFileSync(seedJsonPath, nextSeedJson);
}
for (const [book, verses] of bsbByBook) {
  const payload = { verses };
  const bl = layoutByBook.get(book);
  if (bl) payload.chapterLayout = bl;
  const bh = headingsByBook.get(book);
  if (bh) payload.chapterHeadings = bh;
  fs.writeFileSync(path.join(BSB_BOOKS_DIR, `${book}.json`), JSON.stringify(payload));
}
if (fs.existsSync(path.join(ROOT, "src/data/route-bible-suggestions.json"))) {
  fs.copyFileSync(
    path.join(ROOT, "src/data/route-bible-suggestions.json"),
    path.join(DATA_DIR, "rb-suggestions.json"),
  );
}
if (fs.existsSync(path.join(ROOT, "src/data/search-pack.json.br"))) {
  fs.copyFileSync(
    path.join(ROOT, "src/data/search-pack.json.br"),
    path.join(DATA_DIR, "search-pack.json.br"),
  );
}
if (fs.existsSync(path.join(ROOT, "src/data/extract-pack.json.br"))) {
  fs.copyFileSync(
    path.join(ROOT, "src/data/extract-pack.json.br"),
    path.join(DATA_DIR, "extract-pack.json.br"),
  );
}

// 7b. Build lossless binary corpus packs (content-hashed via SHA-256 stamp so git checkout mtimes
//     and CI caches never trigger needless 40s LZMA-9 + Brotli-11 rebuilds; on fresh CI/Cloudflare
//     Workers Builds without a local pack cache, downloads & SHA-256-verifies unchanged packs from
//     the live edge in <1s and falls back to local build whenever any input changes):
//   - iOS: `public/data/corpus.ilpack` (LZMA-9) + `ios/Interleaf/Resources/seed.ilpack`
//   - Web: `public/data/corpus-web.ilpack.br` (Brotli-11 of exact uncompressed ILPK stream, served at `/pack/corpus-web.ilpack`)
{
  const packScript = path.join(ROOT, "scripts/build-ios-corpus-pack.py");
  const fullPackPath = path.join(DATA_DIR, "corpus.ilpack");
  const webPackBrPath = path.join(DATA_DIR, "corpus-web.ilpack.br");
  const seedPackPath = path.join(ROOT, "ios/Interleaf/Resources/seed.ilpack");
  const stampPath = path.join(DATA_DIR, ".corpus-pack.sha256");
  const manifestPath = path.join(DATA_DIR, "corpus-pack.json");
  const packInputs = [
    packScript,
    path.join(ROOT, "src/data/corpus.json"),
    path.join(ROOT, "src/data/strongs-align.json"),
    path.join(ROOT, "src/data/strongs-lexicon.json"),
    path.join(ROOT, "src/data/route-bible-suggestions.json"),
    path.join(ROOT, "src/data/xrefs-tsk.tsv.gz"),
  ];
  const sha256Buf = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
  const hash = crypto.createHash("sha256");
  for (const p of packInputs) {
    hash.update(path.relative(ROOT, p));
    hash.update("\0");
    if (fs.existsSync(p)) {
      hash.update(fs.readFileSync(p));
    }
    hash.update("\0");
  }
  const expectedStamp = hash.digest("hex");
  const storedStamp = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, "utf8").trim() : "";
  const forceRebuild = process.env.INTERLEAF_REBUILD_CORPUS === "1";
  let stampMatches = !forceRebuild && storedStamp === expectedStamp;

  const missingLocalPack =
    !fs.existsSync(fullPackPath) || !fs.existsSync(webPackBrPath) || !stampMatches;

  if (
    missingLocalPack &&
    !forceRebuild &&
    process.env.INTERLEAF_OFFLINE !== "1" &&
    fs.existsSync(seedPackPath)
  ) {
    const origins = (
      process.env.INTERLEAF_CORPUS_CACHE_ORIGIN
        ? [process.env.INTERLEAF_CORPUS_CACHE_ORIGIN]
        : ["https://interleaf.bible", "https://interleaf.dpshade.workers.dev"]
    ).map((u) => u.replace(/\/+$/, ""));
    const tag = expectedStamp.slice(0, 12);
    const t0 = Date.now();
    for (const origin of origins) {
      try {
        const metaRes = await fetch(`${origin}/data/corpus-pack.json?v=${tag}`, {
          signal: AbortSignal.timeout(4000),
        });
        if (!metaRes.ok) continue;
        const manifest = await metaRes.json();
        if (
          !manifest ||
          manifest.version !== 1 ||
          manifest.inputSha256 !== expectedStamp ||
          typeof manifest.corpusIlpackSha256 !== "string" ||
          typeof manifest.corpusWebBrSha256 !== "string"
        ) {
          continue;
        }
        const [corpusRes, webBrRes] = await Promise.all([
          fetch(`${origin}/data/corpus.ilpack?v=${tag}`, {
            signal: AbortSignal.timeout(15000),
          }),
          fetch(`${origin}/data/corpus-web.ilpack.br?v=${tag}`, {
            signal: AbortSignal.timeout(15000),
          }),
        ]);
        if (!corpusRes.ok || !webBrRes.ok) continue;
        const [corpusBuf, webBrBuf] = await Promise.all([
          corpusRes.arrayBuffer().then((b) => Buffer.from(b)),
          webBrRes.arrayBuffer().then((b) => Buffer.from(b)),
        ]);
        if (
          corpusBuf.length !== manifest.corpusIlpackBytes ||
          corpusBuf.length <= 10 ||
          corpusBuf.subarray(0, 4).toString("ascii") !== "ILPK" ||
          sha256Buf(corpusBuf) !== manifest.corpusIlpackSha256 ||
          webBrBuf.length !== manifest.corpusWebBrBytes ||
          sha256Buf(webBrBuf) !== manifest.corpusWebBrSha256
        ) {
          continue;
        }
        fs.writeFileSync(fullPackPath, corpusBuf);
        fs.writeFileSync(webPackBrPath, webBrBuf);
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
        fs.writeFileSync(stampPath, expectedStamp + "\n");
        stampMatches = true;
        console.log(
          `Fetched cached corpus packs from ${origin} in ${Date.now() - t0}ms (input ${tag}, corpus.ilpack ${corpusBuf.length.toLocaleString()} bytes, corpus-web.ilpack.br ${webBrBuf.length.toLocaleString()} bytes)`,
        );
        break;
      } catch {
        // Network unavailable or origin unreachable; try next origin or fall back to local build.
      }
    }
  }

  const needsPack =
    fs.existsSync(packScript) &&
    (!fs.existsSync(fullPackPath) || !fs.existsSync(seedPackPath) || !stampMatches);
  if (needsPack) {
    execFileSync("python3", [packScript], { cwd: ROOT, stdio: "inherit" });
  }
  const needsWebBr =
    fs.existsSync(fullPackPath) && (!fs.existsSync(webPackBrPath) || !stampMatches || needsPack);
  if (needsWebBr) {
    const rawIlpack = execFileSync(
      "python3",
      [
        "-c",
        "import lzma, sys; d = open(sys.argv[1], 'rb').read(); sys.stdout.buffer.write(d[:10] + lzma.decompress(d[10:], format=lzma.FORMAT_XZ))",
        fullPackPath,
      ],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    const webBr = zlib.brotliCompressSync(rawIlpack, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    });
    fs.writeFileSync(webPackBrPath, webBr);
    console.log(
      `Built corpus-web.ilpack.br (${webBr.length.toLocaleString()} bytes Brotli-11 from ${rawIlpack.length.toLocaleString()} bytes raw ILPK)`,
    );
  }
  if (fs.existsSync(fullPackPath) && fs.existsSync(webPackBrPath)) {
    if (!stampMatches) {
      fs.writeFileSync(stampPath, expectedStamp + "\n");
    }
    if (!stampMatches || !fs.existsSync(manifestPath)) {
      const corpusBuf = fs.readFileSync(fullPackPath);
      const webBrBuf = fs.readFileSync(webPackBrPath);
      const manifest = {
        version: 1,
        inputSha256: expectedStamp,
        corpusIlpackSha256: sha256Buf(corpusBuf),
        corpusIlpackBytes: corpusBuf.length,
        corpusWebBrSha256: sha256Buf(webBrBuf),
        corpusWebBrBytes: webBrBuf.length,
      };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    }
  }
}

// 7c. Stage static QL per-book corpus slices, lexicon/interlinear, and chapter shards into `public/ql-shards/`
await syncQlShards(ROOT, PUBLIC);

// 8. Cloudflare static headers for clean agent content-types & CORS
fs.writeFileSync(
  path.join(PUBLIC, "_headers"),
  [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "",
    "/sw.js",
    "  Cache-Control: no-cache",
    "  Service-Worker-Allowed: /",
    "",
    "/version.json",
    "  Content-Type: application/json; charset=utf-8",
    "  Cache-Control: no-cache",
    "  Access-Control-Allow-Origin: *",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    "/fonts/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/*",
    "  Content-Type: application/json; charset=utf-8",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/*.ilpack",
    "  Content-Type: application/octet-stream",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/corpus-pack.json",
    "  Content-Type: application/json; charset=utf-8",
    "  Cache-Control: no-cache",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/corpus-web.ilpack.br",
    "  Content-Type: application/octet-stream",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/search-pack.json.br",
    "  Content-Type: application/octet-stream",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/data/extract-pack.json.br",
    "  Content-Type: application/octet-stream",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/docs/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/docs/*/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/docs/llms-full.txt",
    "  Content-Type: text/plain; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/docs/search.json",
    "  Content-Type: application/json; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/llms.txt",
    "  Content-Type: text/plain; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/openapi.json",
    "  Content-Type: application/openapi+json; charset=utf-8",
    "  Cache-Control: public, max-age=300",
    "  Access-Control-Allow-Origin: *",
    "",
    "/.well-known/agent-skills/index.json",
    "  Content-Type: application/json; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/.well-known/agent-skills/interleaf/SKILL.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/skills/interleaf/SKILL.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/examples/*.leaf",
    "  Content-Type: text/plain; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/interleaf_reader.wasm",
    "  Content-Type: application/wasm",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/interleaf_wasm.wasm",
    "  Content-Type: application/wasm",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/interleaf-core.mjs",
    "  Content-Type: text/javascript; charset=utf-8",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
    "/interleaf-core.d.ts",
    "  Content-Type: text/plain; charset=utf-8",
    "  Cache-Control: public, max-age=86400",
    "  Access-Control-Allow-Origin: *",
    "",
  ].join("\n"),
);

console.log(`Synced agentic discovery artifacts into public/ (SKILL.md ${digest})`);
