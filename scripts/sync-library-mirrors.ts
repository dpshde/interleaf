#!/usr/bin/env bun
/**
 * Syncs Interleaf's canonical Open `.leaf` Library on GitHub (`dpshde/interleaf-library`,
 * single source of truth) downstream to Cloudflare R2 (`interleaf.bible/library/*`),
 * GitHub Release tarballs (`--tag=vYYYY.MM.N`), and Hugging Face (`dpshade22/open-bible-commentaries`)
 * with 3-way parity verification.
 *
 * NEVER overwrites or wipes `dpshde/interleaf-library` from R2.
 *
 * Usage:
 *   mise run pipe:sync-mirrors -- --check             # read-only 3-way parity check (GitHub <-> R2 <-> HF)
 *   mise run pipe:sync-mirrors -- --dry-run           # WASM-verify & stage locally without uploading
 *   mise run pipe:sync-mirrors -- --r2-only           # compile & upload GitHub -> R2 edge cache only
 *   mise run pipe:sync-mirrors -- --hf-only           # sync GitHub -> Hugging Face Parquet + .leaf only
 *   mise run pipe:sync-mirrors -- --tag=v2026.12.3    # also cut GitHub Release tarballs on dpshde/interleaf-library
 *   mise run pipe:sync-mirrors -- --source-dir=../interleaf-library # use a local clone instead of cloning
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDocument } from "../src/core/parser";
import { getBooksCatalog, initInterleafWasm } from "../src/core/wasm-bridge";

const R2_BASE = "https://interleaf.bible/library";
const GH_REPO = "dpshde/interleaf-library";
const HF_REPO = "dpshade22/open-bible-commentaries";

interface CanonicalPackSpec {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly quality?: "clean" | "minor-artifacts" | "raw-ocr";
  readonly qualityNote?: string;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly path?: string;
  readonly dir?: string;
  readonly r2Path?: string;
  readonly r2Dir?: string;
  readonly r2FullPath?: string;
}

interface CatalogTotals {
  readonly packs: number;
  readonly files: number;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
}

function isPublicDomain(license: string): boolean {
  return /(?:public domain|\bcc0\b)/i.test(license) && !/cc[- ]by/i.test(license);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as T;
}

function extractLeafBody(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const startIdx = lines.findIndex(
    (line) => line.startsWith("@") || line.startsWith("chain ") || line.startsWith("rule "),
  );
  if (startIdx < 0) return "";
  return lines.slice(startIdx).join("\n").trim();
}

function assembleFullPackLeaf(
  spec: CanonicalPackSpec,
  orderedShards: readonly { readonly bookCode: string; readonly rawText: string }[],
): string {
  const licenseLine = spec.licenseUrl ? `${spec.license} (${spec.licenseUrl})` : spec.license;
  const escapedTitle = spec.title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const headerLines = [
    `# Source: ${spec.title}`,
    `# Upstream: ${spec.upstreamUrl}`,
    `# License: ${licenseLine}`,
    `title "${escapedTitle}"`,
    `v11n eng`,
    `by ${spec.by}`,
  ];
  const bodies = orderedShards.map((s) => extractLeafBody(s.rawText)).filter((b) => b.length > 0);
  return `${headerLines.join("\n")}\n\n${bodies.join("\n\n")}\n`;
}

function buildHuggingFaceReadme(
  outPacks: readonly Record<string, unknown>[],
  totals: {
    readonly packs: number;
    readonly publicDomainPacks: number;
    readonly cleanPacks: number;
    readonly files: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly chains: number;
  },
): string {
  const fmt = (n: number): string => n.toLocaleString("en-US");
  const pdPacks = outPacks.filter((p) => p.publicDomain === true);
  const pdNotes = pdPacks.reduce((s, p) => s + Number(p.notes ?? 0), 0);
  const pdXrefs = pdPacks.reduce((s, p) => s + Number(p.xrefs ?? 0), 0);
  const pdChains = pdPacks.reduce((s, p) => s + Number(p.chains ?? 0), 0);

  const rows = outPacks
    .map((p) => {
      const id = String(p.id);
      const cat = String(p.category);
      const notes = fmt(Number(p.notes ?? 0));
      const xrefs = fmt(Number(p.xrefs ?? 0));
      const chains = fmt(Number(p.chains ?? 0));
      const quality = String(p.quality ?? "clean");
      const license = String(p.license ?? "");
      const pd = p.publicDomain === true ? "`true`" : "`false`";
      return `| \`${id}\` | \`${cat}\` | ${notes} | ${xrefs} | ${chains} | \`${quality}\` | ${license} | ${pd} |`;
    })
    .join("\n");

  return `---
pretty_name: Open Bible Commentaries & Cross-References (.leaf)
language:
  - en
  - he
  - grc
license: other
license_name: mixed-public-domain-cc0-cc-by-cc-by-sa
license_link: https://github.com/dpshde/interleaf-library/blob/main/LICENSES.md
size_categories:
  - 100K<n<1M
task_categories:
  - text-retrieval
  - question-answering
tags:
  - bible
  - bible-commentary
  - cross-references
  - theology
  - scripture
  - church-fathers
  - creeds
  - hymns
  - rag
  - interleaf
  - leaf
  - plain-text
configs:
  - config_name: notes
    default: true
    data_files:
      - split: train
        path: data/notes-*.parquet
  - config_name: xrefs
    data_files:
      - split: train
        path: data/xrefs-*.parquet
  - config_name: chains
    data_files:
      - split: train
        path: data/chains-*.parquet
---

# Open Bible Commentaries & Cross-References (\`.leaf\`)

**${totals.packs} open-licensed Bible commentaries, Church Fathers, classic theological treatises, study notes, geography & timeline references, hymns, historic creeds & catechisms, and Scripture cross-reference graphs**, published as both query-ready **Parquet** tables (\`notes\`, \`xrefs\`, \`chains\`) and their canonical plain-text **[\`.leaf\`](https://github.com/dpshde/interleaf/blob/main/SPEC.md)** source files under [\`leaf/\`](./leaf).

- **${fmt(totals.notes)}** verse-anchored commentary, patristic, treatise, reference, hymn, catechism & study notes (\`notes\` config, default)
- **${fmt(totals.xrefs)}** cross-references (\`xrefs\` config — including TSK, Eusebian Canons, OT-in-NT quotations, creedal proof texts, and treatise Scripture indices)
- **${fmt(totals.chains)}** ordered doctrinal, liturgical, and topical chains (\`chains\` config)
- **${fmt(totals.files)}** validated UTF-8 \`.leaf\` files (\`0\` parse errors, \`0\` warnings against 85-book Paratext \`v11n: eng\` bounds, \`100%\` formatter-idempotent)
- **${totals.cleanPacks} of ${totals.packs} packs mechanically verified \`clean\`** (\`quality\` column: \`clean\`, \`minor-artifacts\`, or \`raw-ocr\`; packs with minor upstream formatting/OCR quirks are explicitly labeled in \`catalog.json\` with a \`qualityNote\`)
- **${totals.publicDomainPacks} Public Domain / CC0 packs** (\`${fmt(pdNotes)}\` notes, \`${fmt(pdXrefs)}\` xrefs, \`${fmt(pdChains)}\` chains) filterable with \`public_domain == True\`

---

## Quickstart

### Hugging Face \`datasets\` (Parquet)

\`\`\`python
from datasets import load_dataset

# All ${fmt(totals.notes)} commentary, patristic, treatise, reference, hymn, catechism & study notes
notes = load_dataset("dpshade22/open-bible-commentaries", "notes", split="train")

# Filter to mechanically clean packs only (${totals.cleanPacks} packs)
clean_notes = notes.filter(lambda r: r["quality"] == "clean")

# Filter to Public Domain / CC0 works only (${totals.publicDomainPacks} packs, ${fmt(pdNotes)} notes — zero share-alike terms)
pd_notes = notes.filter(lambda r: r["public_domain"])

# Complete ${fmt(totals.xrefs)} cross-references & ${fmt(totals.chains)} chains
xrefs = load_dataset("dpshade22/open-bible-commentaries", "xrefs", split="train")
chains = load_dataset("dpshade22/open-bible-commentaries", "chains", split="train")
\`\`\`

### Native \`.leaf\` Parsing (Python / JS / Rust)

Every Parquet row includes \`leaf_path\` and \`leaf_line\` pointing straight back to its human-readable \`.leaf\` source file under [\`leaf/\`](./leaf). Parse, query, format, or merge \`.leaf\` files natively with zero external dependencies:

\`\`\`python
# pip install interleaf-core
from pathlib import Path
import interleaf_core as interleaf

doc = interleaf.parse(Path("leaf/ante-nicene-citations/JHN.leaf").read_text())
jhn1 = [a for a in doc["artifacts"] if a["kind"] == "note" and interleaf.ref_in_scope(a["ref"], "JHN.1")]
print(jhn1[0]["ref"], jhn1[0]["blame"]["by"], jhn1[0]["text"][:140])
\`\`\`

\`\`\`ts
// npm install interleaf
import fs from "node:fs";
import { loadInterleaf } from "interleaf";

const leaf = await loadInterleaf();
const doc = leaf.parse(fs.readFileSync("leaf/tsk/ROM.leaf", "utf8"));
const rom828 = doc.artifacts.filter((a) => a.kind === "xref" && a.from === "ROM.8.28");
\`\`\`

---

## Included Packs, Quality & Licenses

See [\`LICENSES.md\`](./LICENSES.md) for full per-pack upstream URLs and terms, and [\`catalog.json\`](./catalog.json) for per-pack \`qualityNote\` details. Each pack retains its upstream license; \`quality\` and \`public_domain\` let pipelines filter text cleanliness and licensing in one step.

| \`pack_id\` | Category | Notes | Xrefs | Chains | \`quality\` | License | \`public_domain\` |
| --- | --- | ---: | ---: | ---: | :---: | --- | :---: |
${rows}

---

## Schema

- **\`notes\`**: \`pack_id\`, \`category\`, \`work_title\`, \`book\` (USFM 3.0 code), \`ref\` (canonical \`v11n: eng\`), \`by\` (\`source:<author>\`), \`tags\`, \`inline_refs\` (validated \`[[BOOK.CH.V]]\` references), \`text\`, \`quality\` (\`clean\` | \`minor-artifacts\` | \`raw-ocr\`), \`license\`, \`public_domain\`, \`leaf_path\`, \`leaf_line\`
- **\`xrefs\`**: \`pack_id\`, \`category\`, \`work_title\`, \`from_book\`, \`from_ref\`, \`to_ref\`, \`bidirectional\`, \`rel\`, \`by\`, \`quality\`, \`license\`, \`public_domain\`, \`leaf_path\`, \`leaf_line\`
- **\`chains\`**: \`pack_id\`, \`category\`, \`work_title\`, \`name\`, \`refs\`, \`rel\`, \`by\`, \`quality\`, \`license\`, \`public_domain\`, \`leaf_path\`, \`leaf_line\`

---

## Mirrors & Tooling

- **GitHub canonical \`.leaf\` repo & release tarballs:** [\`dpshde/interleaf-library\`](https://github.com/dpshde/interleaf-library)
- **\`.leaf\` spec, zero-dependency Rust core & 6-language SDKs:** [\`dpshde/interleaf\`](https://github.com/dpshde/interleaf)
- **Live edge mirror (Brotli-11 / Gzip-9):** \`https://interleaf.bible/library/catalog.json\`
- **Web reader:** [interleaf.bible](https://interleaf.bible)
`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const dryRun = args.includes("--dry-run");
  const uploadStaged = args.includes("--upload-staged");
  const r2Only = args.includes("--r2-only");
  const hfOnly = args.includes("--hf-only");
  const skipR2 = args.includes("--skip-r2") || hfOnly;
  const skipHf = args.includes("--skip-hf") || r2Only;
  const tagArg = args.find((a) => a.startsWith("--tag="))?.slice("--tag=".length) ?? null;
  const sourceDirArg = args.find((a) => a.startsWith("--source-dir="))?.slice("--source-dir=".length) ?? null;

  const [ghCat, r2Cat, hfCat] = await Promise.all([
    fetchJson<{ totals?: CatalogTotals }>(`https://raw.githubusercontent.com/${GH_REPO}/main/catalog.json`).catch(() => null),
    fetchJson<{ totals?: CatalogTotals }>(`${R2_BASE}/catalog.json`).catch(() => null),
    fetchJson<{ totals?: CatalogTotals }>(`https://huggingface.co/datasets/${HF_REPO}/raw/main/catalog.json`).catch(() => null),
  ]);

  const sig = (t?: Partial<CatalogTotals> | null): string =>
    t ? `${t.packs}p/${t.notes}n/${t.xrefs}x/${t.chains}c` : "missing";
  const ghSig = sig(ghCat?.totals);
  const r2Sig = sig(r2Cat?.totals);
  const hfSig = sig(hfCat?.totals);

  console.log(`Live mirror parity: GitHub(canonical)=${ghSig} | R2=${r2Sig} | HuggingFace=${hfSig}`);
  if (checkOnly) {
    if (ghSig === "missing" || ghSig !== r2Sig || ghSig !== hfSig) {
      console.error("DRIFT DETECTED across Open .leaf Library mirrors. Run `mise run pipe:sync-mirrors` to reconcile from GitHub.");
      process.exit(1);
    }
    console.log("All 3 Open .leaf Library surfaces are in exact parity with GitHub canonical upstream.");
    return;
  }

  await initInterleafWasm();
  const canonicalOrder = new Map<string, number>();
  getBooksCatalog().forEach((b, idx) => canonicalOrder.set(b.code, idx));

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-mirror-sync-"));
  const pdDir = path.join(workDir, "pd");
  const fullDir = path.join(workDir, "full");
  const hfDir = path.join(workDir, "hf");
  fs.mkdirSync(pdDir, { recursive: true });
  fs.mkdirSync(fullDir, { recursive: true });
  fs.mkdirSync(path.join(hfDir, "data"), { recursive: true });

  try {
    // 1. Read canonical upstream GitHub repo dpshde/interleaf-library
    const ghDir = sourceDirArg ? path.resolve(process.cwd(), sourceDirArg) : path.join(workDir, "gh-clone");
    if (!sourceDirArg) {
      execFileSync("gh", ["repo", "clone", GH_REPO, ghDir, "--", "--depth", "1"], { stdio: "inherit" });
    }

    const packsManifest = JSON.parse(fs.readFileSync(path.join(ghDir, "packs.json"), "utf8")) as {
      readonly version: number;
      readonly packs: readonly CanonicalPackSpec[];
    };
    if (!packsManifest || packsManifest.version !== 1 || !Array.isArray(packsManifest.packs)) {
      throw new Error(`Invalid packs.json in ${ghDir}`);
    }

    // 2. WASM-verify every .leaf file and extract JSONL for Hugging Face Parquet + release subsets
    const shaLines: string[] = [];
    const outPacks: Array<Record<string, unknown>> = [];
    const jsonlDir = path.join(workDir, "jsonl");
    fs.mkdirSync(jsonlDir, { recursive: true });
    const notesOut = fs.createWriteStream(path.join(jsonlDir, "notes.jsonl"));
    const xrefsOut = fs.createWriteStream(path.join(jsonlDir, "xrefs.jsonl"));
    const chainsOut = fs.createWriteStream(path.join(jsonlDir, "chains.jsonl"));
    let totalFiles = 0;
    let noteRows = 0;
    let xrefRows = 0;
    let chainRows = 0;
    const extractBook = (r: string): string => /^([1-4A-Z]{3})\b/.exec(r || "")?.[1] ?? "";

    for (const p of packsManifest.packs) {
      const pd = isPublicDomain(p.license);
      const entries: Array<{ src: string; rel: string; bk: string | null; r2Path: string }> = [];

      if (p.kind === "single") {
        const rel = p.path ?? `leaf/${p.id}.leaf`;
        entries.push({
          src: path.join(ghDir, rel),
          rel,
          bk: null,
          r2Path: p.r2Path ?? `${p.id}.leaf`,
        });
      } else {
        const dirRel = (p.dir ?? `leaf/${p.id}`).replace(/\/+$/, "");
        const dirAbs = path.join(ghDir, dirRel);
        const r2Dir = (p.r2Dir ?? p.id).replace(/^\/+|\/+$/g, "");
        const shardFiles = fs
          .readdirSync(dirAbs)
          .filter((f) => f.endsWith(".leaf"))
          .map((file) => ({ file, bk: path.basename(file, ".leaf").toUpperCase() }))
          .sort(
            (a, b) =>
              (canonicalOrder.get(a.bk) ?? 999) - (canonicalOrder.get(b.bk) ?? 999) ||
              a.bk.localeCompare(b.bk),
          );
        for (const sf of shardFiles) {
          entries.push({
            src: path.join(dirAbs, sf.file),
            rel: `${dirRel}/${sf.file}`,
            bk: sf.bk,
            r2Path: `${r2Dir}/${sf.file}`,
          });
        }
      }

      const booksOut: Record<string, unknown> = {};
      const orderedShards: Array<{ bookCode: string; rawText: string }> = [];
      let pNotes = 0;
      let pXrefs = 0;
      let pChains = 0;
      let packBytes = 0;
      let singleSha = "";

      for (const e of entries) {
        const buf = fs.readFileSync(e.src);
        const text = buf.toString("utf8");
        const sha = crypto.createHash("sha256").update(buf).digest("hex");
        shaLines.push(`${sha}  ${e.rel}`);
        packBytes += buf.length;
        totalFiles++;

        for (const base of [hfDir, ...(pd ? [pdDir] : [])]) {
          const dst = path.join(base, e.rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, buf);
        }

        const doc = parseDocument(text);
        const errs = doc.diagnostics.filter((d) => d.severity === "error");
        if (errs.length > 0) throw new Error(`Parse error in ${e.rel}: ${errs[0].message}`);

        let fNotes = 0;
        let fXrefs = 0;
        const fChains = doc.chains.length;
        for (const a of doc.artifacts) {
          if (a.kind === "note") {
            fNotes++;
            notesOut.write(JSON.stringify({
              pack_id: p.id, category: p.category, work_title: p.shortTitle,
              book: extractBook(a.ref) || e.bk || "", ref: a.ref, by: a.blame.by,
              tags: [...a.tags], inline_refs: [...a.inlineRefs], text: a.text,
              quality: p.quality ?? "clean",
              license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: a.line,
            }) + "\n");
            noteRows++;
          } else if (a.kind === "xref") {
            fXrefs++;
            xrefsOut.write(JSON.stringify({
              pack_id: p.id, category: p.category, work_title: p.shortTitle,
              from_book: extractBook(a.from) || e.bk || "", from_ref: a.from, to_ref: a.to,
              bidirectional: a.bidirectional, rel: a.rel, by: a.blame.by,
              quality: p.quality ?? "clean",
              license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: a.line,
            }) + "\n");
            xrefRows++;
          }
        }
        for (const c of doc.chains) {
          chainsOut.write(JSON.stringify({
            pack_id: p.id, category: p.category, work_title: p.shortTitle,
            name: c.name, refs: [...c.refs], rel: c.rel, by: c.blame.by,
            quality: p.quality ?? "clean",
            license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: c.line,
          }) + "\n");
          chainRows++;
        }

        pNotes += fNotes;
        pXrefs += fXrefs;
        pChains += fChains;

        if (e.bk) {
          orderedShards.push({ bookCode: e.bk, rawText: text });
          booksOut[e.bk] = { path: e.rel, r2Path: e.r2Path, notes: fNotes, xrefs: fXrefs, chains: fChains, rawBytes: buf.length, sha256: sha };
        } else {
          singleSha = sha;
          fs.writeFileSync(path.join(fullDir, `${p.id}.leaf`), buf);
        }
      }

      if (p.kind === "sharded" && orderedShards.length > 0) {
        fs.writeFileSync(path.join(fullDir, `${p.id}.leaf`), assembleFullPackLeaf(p, orderedShards), "utf8");
      }

      outPacks.push({
        id: p.id, category: p.category, title: p.title, shortTitle: p.shortTitle,
        author: p.author, by: p.by, description: p.description, license: p.license,
        licenseUrl: p.licenseUrl, publicDomain: pd,
        ...(p.quality ? { quality: p.quality } : {}),
        ...(p.qualityNote ? { qualityNote: p.qualityNote } : {}),
        upstreamUrl: p.upstreamUrl,
        kind: p.kind, notes: pNotes, xrefs: pXrefs, chains: pChains, rawBytes: packBytes,
        ...(p.kind === "single"
          ? { path: p.path ?? `leaf/${p.id}.leaf`, r2Path: p.r2Path ?? `${p.id}.leaf`, sha256: singleSha }
          : { bookCount: Object.keys(booksOut).length, r2FullPath: p.r2FullPath ?? `${p.id}.leaf`, books: booksOut }),
      });
    }

    await Promise.all([
      new Promise<void>((r) => notesOut.end(r)),
      new Promise<void>((r) => xrefsOut.end(r)),
      new Promise<void>((r) => chainsOut.end(r)),
    ]);

    shaLines.sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
    const releaseTag = tagArg ?? `v${new Date().toISOString().slice(0, 7).replace("-", ".")}`;
    const mirrorCatalog = {
      version: 1,
      release: releaseTag,
      sourceSnapshot: new Date().toISOString(),
      format: "interleaf (.leaf) Part I v1.0-rc1",
      specUrl: "https://github.com/dpshde/interleaf/blob/main/SPEC.md",
      totals: {
        packs: outPacks.length,
        publicDomainPacks: outPacks.filter((p) => p.publicDomain).length,
        cleanPacks: outPacks.filter((p) => p.quality === "clean").length,
        files: totalFiles,
        notes: noteRows,
        xrefs: xrefRows,
        chains: chainRows,
        rawBytes: outPacks.reduce((s, p) => s + Number(p.rawBytes), 0),
      },
      packs: outPacks,
    };

    const catText = `${JSON.stringify(mirrorCatalog, null, 2)}\n`;
    const shaText = `${shaLines.join("\n")}\n`;
    fs.writeFileSync(path.join(hfDir, "catalog.json"), catText);
    fs.writeFileSync(path.join(hfDir, "SHA256SUMS.txt"), shaText);
    fs.writeFileSync(path.join(hfDir, "README.md"), buildHuggingFaceReadme(outPacks, mirrorCatalog.totals));

    console.log(`WASM-verified ${totalFiles} files from ${GH_REPO} (${noteRows} notes, ${xrefRows} xrefs, ${chainRows} chains; 0 errors).`);

    // 3. Compile and publish canonical GitHub -> Cloudflare R2 edge cache (Brotli-11 / Gzip-9 / Graph Atlases)
    if (!skipR2) {
      const pubArgs = ["run", "scripts/publish-library-r2.ts", `--source-dir=${ghDir}`];
      if (dryRun) pubArgs.push("--build-only");
      if (uploadStaged) pubArgs.push("--upload-staged");
      execFileSync("bun", pubArgs, { stdio: "inherit" });
    }

    if (dryRun) {
      console.log("--dry-run complete; skipping GitHub Release creation and Hugging Face push.");
      return;
    }

    // 4. Optional GitHub Release tarballs built directly from canonical dpshde/interleaf-library
    if (tagArg) {
      const relDir = path.join(workDir, "rel");
      fs.mkdirSync(relDir, { recursive: true });
      for (const f of ["LICENSE", "LICENSES.md", "CITATION.cff", "README.md"]) {
        const src = path.join(ghDir, f);
        if (fs.existsSync(src) && f !== "README.md") {
          fs.copyFileSync(src, path.join(pdDir, f));
          fs.copyFileSync(src, path.join(fullDir, f));
        }
      }
      fs.writeFileSync(path.join(fullDir, "catalog.json"), catText);
      fs.writeFileSync(
        path.join(pdDir, "catalog.json"),
        `${JSON.stringify({ ...mirrorCatalog, subset: "public-domain", packs: outPacks.filter((p) => p.publicDomain) }, null, 2)}\n`,
      );
      const env = { ...process.env, COPYFILE_DISABLE: "1" };
      const extraGhFiles = fs.existsSync(path.join(ghDir, "CITATION.cff")) ? ["CITATION.cff"] : [];
      const extraPdFiles = fs.existsSync(path.join(pdDir, "CITATION.cff")) ? ["CITATION.cff"] : [];
      execFileSync("tar", ["-C", ghDir, "-czf", path.join(relDir, `interleaf-library-${tagArg}-all.tar.gz`), "README.md", "LICENSE", "LICENSES.md", ...extraGhFiles, "packs.json", "catalog.json", "SHA256SUMS.txt", "leaf"], { env });
      execFileSync("tar", ["-C", pdDir, "-czf", path.join(relDir, `interleaf-library-${tagArg}-public-domain.tar.gz`), "LICENSE", "LICENSES.md", ...extraPdFiles, "catalog.json", "leaf"], { env });
      execFileSync("tar", ["-C", fullDir, "-czf", path.join(relDir, `interleaf-library-${tagArg}-full-works.tar.gz`), "."], { env });
      const sums = ["all", "public-domain", "full-works"].map((k) => {
        const fname = `interleaf-library-${tagArg}-${k}.tar.gz`;
        const h = crypto.createHash("sha256").update(fs.readFileSync(path.join(relDir, fname))).digest("hex");
        return `${h}  ${fname}`;
      });
      fs.writeFileSync(path.join(relDir, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
      execFileSync("gh", [
        "release", "create", tagArg,
        path.join(relDir, `interleaf-library-${tagArg}-all.tar.gz`),
        path.join(relDir, `interleaf-library-${tagArg}-public-domain.tar.gz`),
        path.join(relDir, `interleaf-library-${tagArg}-full-works.tar.gz`),
        path.join(relDir, "SHA256SUMS.txt"),
        "--repo", GH_REPO, "--title", `Open .leaf Library ${tagArg}`,
        "--notes", `Built from canonical ${GH_REPO} (${outPacks.length} packs, ${totalFiles} files, ${noteRows} notes, ${xrefRows} xrefs, ${chainRows} chains).`,
      ], { stdio: "inherit" });
    }

    // 5. Sync Hugging Face dataset dpshade22/open-bible-commentaries (Parquet + .leaf) from GitHub
    if (!skipHf) {
      if (!process.env.HF_TOKEN && !fs.existsSync(path.join(os.homedir(), ".cache/huggingface/token"))) {
        throw new Error("Hugging Face sync requires HF_TOKEN env var or `hf auth login` (~/.cache/huggingface/token). Pass --r2-only to skip HF.");
      }
      const pyScript = `
import json, os, sys, tempfile
import pyarrow as pa
import pyarrow.parquet as pq
from datasets import load_dataset
from huggingface_hub import HfApi

jsonl_dir, hf_dir, repo_id = sys.argv[1], sys.argv[2], sys.argv[3]
exp_n, exp_x, exp_c = int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
schemas = {
    "notes": pa.schema([
        ("pack_id", pa.string()), ("category", pa.string()), ("work_title", pa.string()),
        ("book", pa.string()), ("ref", pa.string()), ("by", pa.string()),
        ("tags", pa.list_(pa.string())), ("inline_refs", pa.list_(pa.string())),
        ("text", pa.string()), ("quality", pa.string()), ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
    "xrefs": pa.schema([
        ("pack_id", pa.string()), ("category", pa.string()), ("work_title", pa.string()),
        ("from_book", pa.string()), ("from_ref", pa.string()), ("to_ref", pa.string()),
        ("bidirectional", pa.bool_()), ("rel", pa.string()), ("by", pa.string()),
        ("quality", pa.string()), ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
    "chains": pa.schema([
        ("pack_id", pa.string()), ("category", pa.string()), ("work_title", pa.string()),
        ("name", pa.string()), ("refs", pa.list_(pa.string())), ("rel", pa.string()),
        ("by", pa.string()), ("quality", pa.string()), ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
}
for name, schema in schemas.items():
    rows = [json.loads(line) for line in open(os.path.join(jsonl_dir, f"{name}.jsonl"), encoding="utf-8")]
    pq.write_table(pa.Table.from_pylist(rows, schema=schema), os.path.join(hf_dir, "data", f"{name}-00000-of-00001.parquet"), compression="zstd", compression_level=9)
api = HfApi()
import shutil
for fname in ["LICENSE", "LICENSES.md", "packs.json"]:
    src = os.path.join(sys.argv[7], fname)
    if os.path.exists(src):
        shutil.copy2(src, os.path.join(hf_dir, fname))
with tempfile.TemporaryDirectory() as tmp_cache:
    for cfg, exp in [("notes", exp_n), ("xrefs", exp_x), ("chains", exp_c)]:
        ds = load_dataset(hf_dir, cfg, split="train", cache_dir=tmp_cache)
        assert len(ds) == exp, f"{cfg}: expected {exp}, got {len(ds)}"
commit = api.upload_folder(folder_path=hf_dir, repo_id=repo_id, repo_type="dataset", commit_message=f"Sync Open .leaf Library from GitHub (${GH_REPO}: {exp_n} notes, {exp_x} xrefs, {exp_c} chains)")
print("HF synced:", commit.commit_url)
`;
      execFileSync(
        "mise",
        ["x", "uv@0.13.10", "--", "uv", "run", "--with", "pyarrow", "--with", "datasets", "--with", "huggingface_hub", "python", "-c", pyScript, jsonlDir, hfDir, HF_REPO, String(noteRows), String(xrefRows), String(chainRows), ghDir],
        { stdio: "inherit" },
      );
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`sync-library-mirrors error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
