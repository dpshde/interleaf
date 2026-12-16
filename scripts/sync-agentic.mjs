import crypto from "crypto";
import fs from "fs";
import path from "path";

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
const skillBytes = copyFile("skills/interleaf/SKILL.md", "skills/interleaf/SKILL.md");
copyFile("skills/interleaf/SKILL.md", ".well-known/agent-skills/interleaf/SKILL.md");

// 2. Compute exact SHA-256 digest for RFC / agentskills.io discovery 0.2.0
const digest = `sha256:${crypto.createHash("sha256").update(skillBytes).digest("hex")}`;

const agentSkillsIndex = {
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: [
    {
      name: "interleaf",
      type: "skill-md",
      description:
        "Author, validate, format, and query plain-text Bible study files (.leaf) using the Interleaf v0.1 format (tentative name). Covers strict human/AI blame, cross-chapter refs, multi-line note: outlines, read logs, Strong's rules, and declarative queries.",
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

// 3. Emit robots.txt (permissive, clean sitemap pointer)
fs.writeFileSync(
  path.join(PUBLIC, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: /sitemap.xml\n`,
);

// 4. Emit sitemap.xml
const SITE_ORIGIN = (process.env.INTERLEAF_ORIGIN || "https://interleaf.dpshade.workers.dev").replace(/\/$/, "");
const pages = [
  "/",
  "/index.md",
  "/llms.txt",
  "/SPEC.md",
  "/skills/interleaf/SKILL.md",
  "/.well-known/agent-skills/index.json",
  "/vectors/v0.1.json",
  "/editors/interleaf.tmLanguage.json",
  "/examples/romans-8-study.leaf",
  "/examples/strongs-chesed.leaf",
];
const today = new Date().toISOString().slice(0, 10);
const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.map(
    (p) =>
      `  <url>\n    <loc>${SITE_ORIGIN}${p}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`,
  ),
  "</urlset>",
  "",
].join("\n");
fs.writeFileSync(path.join(PUBLIC, "sitemap.xml"), sitemap);

// 5. Emit lean, high-signal llms.txt
const llmsTxt = `# Interleaf (tentative name)

> Agent-first, human-editable plain-text Bible study language (.leaf), zero-dependency Rust core, and calm Effect UI reader.

Interleaf stores a lifelong Bible study—highlights, cross-references, chains, multi-line outlines, completed reading logs, and Strong's marking rules—in one readable UTF-8 text file with strict structural human/AI blame.

## Documentation & Spec

- [Homepage (Markdown mirror)](/index.md): Overview, quickstart, syntax example, and CLI usage
- [Formal Specification v0.1](/SPEC.md): Complete grammar, canonical refs (1,189-chapter v11n:eng), strict blame rules, queries, and diagnostic codes (E001-E019)
- [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md): Ready-to-install agent skill for authoring and validating .leaf files
- [Agent Skills Discovery Index](/.well-known/agent-skills/index.json): Machine-readable skills index (agentskills.io 0.2.0) with SHA-256 digest

## Conformance, Grammar & Examples

- [Conformance Test Vectors (v0.1)](/vectors/v0.1.json): Multi-client test suite covering refs, cross-chapter spans, strict blame, multi-line notes, read logs, and queries
- [TextMate Syntax Grammar](/editors/interleaf.tmLanguage.json): Syntax highlighting for VS Code, Shiki, and Obsidian
- [Example: Romans 8 Study](/examples/romans-8-study.leaf): Mixed human, AI-proposed, and TSK annotations with cross-chapter pericope, chain, Strong's rule, and read log
- [Example: Strong's Chesed Study](/examples/strongs-chesed.leaf): Cross-translation Strong's inductive layers (BSB & KJV)
- [GitHub Repository](https://github.com/dpshde/interleaf): Open-source TypeScript + zero-dependency Rust core and Effect UI app
- [XML Sitemap](/sitemap.xml): Canonical list of published pages and artifacts
`;
fs.writeFileSync(path.join(PUBLIC, "llms.txt"), llmsTxt);

// 6. Emit full Markdown mirror of homepage (/index.md)
const indexMd = `---
title: "Interleaf — Plain-Text Bible Study Language & Reader"
description: "Agent-first, human-editable plain-text Bible study language (.leaf) with strict human/AI blame, zero-dependency Rust core, Strong's rules, and Effect UI reader."
spec: "/SPEC.md"
skill: "/skills/interleaf/SKILL.md"
llms: "/llms.txt"
---

# Interleaf *(tentative name)*

**An agent-first, human-editable plain-text Bible study language (\`.leaf\`), zero-dependency Rust core, and calm book-style Effect UI reader.**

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
  note "The Fourth Servant Song spans across the chapter break." #servant

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
\`\`\`

## Strict Human–AI Blame

* Every file MUST declare \`by <actor>\` (\`human:<id>\`, \`source:<id>\`, \`ai:<model>\`, \`group:<id>\`).
* \`ai:*\` artifacts are **always** \`proposed\` until a human stamps \`verified human:<id> YYYY-MM-DD\`—preserving original AI attribution forever.
* Attempting \`status verified\` on an \`ai:*\` actor fails validation (\`E003\`).

## CLI Validation & Queries

\`\`\`bash
interleaf check examples/romans-8-study.leaf
interleaf query examples/romans-8-study.leaf 'artifacts where by = ai:* and verified = none' --json
interleaf bench
\`\`\`

## Canonical Resources

* [Formal Specification (SPEC.md)](/SPEC.md)
* [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md)
* [Agent Skills Discovery Index](/.well-known/agent-skills/index.json)
* [llms.txt](/llms.txt)
* [Conformance Test Vectors (v0.1)](/vectors/v0.1.json)
* [TextMate Grammar](/editors/interleaf.tmLanguage.json)
* [GitHub Repository](https://github.com/dpshde/interleaf)
`;
fs.writeFileSync(path.join(PUBLIC, "index.md"), indexMd);

// 7. Emit crisp minimal SVG OG image (/og.svg)
fs.writeFileSync(
  path.join(PUBLIC, "og.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#fdfcfa"/>
  <rect x="72" y="72" width="1056" height="486" rx="16" fill="none" stroke="#e8e3d9" stroke-width="2"/>
  <text x="120" y="250" font-family="Georgia, serif" font-size="76" font-weight="500" fill="#221f1c">Interleaf</text>
  <text x="120" y="325" font-family="system-ui, sans-serif" font-size="30" fill="#6c665d">Agent-first, human-editable plain-text Bible study language (.leaf)</text>
  <text x="120" y="420" font-family="monospace" font-size="24" fill="#b8423e">@ROM.8.1-2  mark blue "no condemnation"  ·  strict human/AI blame</text>
</svg>\n`,
);

// 8. Cloudflare static headers for clean agent content-types & CORS
fs.writeFileSync(
  path.join(PUBLIC, "_headers"),
  [
    "/*.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "",
    "/llms.txt",
    "  Content-Type: text/plain; charset=utf-8",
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
  ].join("\n"),
);

console.log(`Synced agentic discovery artifacts into public/ (SKILL.md ${digest})`);
