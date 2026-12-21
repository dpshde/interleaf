#!/usr/bin/env bun
/**
 * Syncs Interleaf's live Cloudflare R2 Open `.leaf` Library (single source of truth)
 * to its public external mirrors so R2, GitHub (`dpshde/interleaf-library`), and
 * Hugging Face (`dpshade22/open-bible-commentaries`) stay in exact 3-way parity.
 *
 * Usage:
 *   mise run pipe:sync-mirrors -- --check             # read-only 3-way parity check
 *   mise run pipe:sync-mirrors -- --dry-run           # download, WASM-verify & stage Parquet locally without pushing
 *   mise run pipe:sync-mirrors -- --tag=v2026.12.2    # sync both GitHub (+ release) & Hugging Face
 *   mise run pipe:sync-mirrors -- --github-only       # sync GitHub mirror only
 *   mise run pipe:sync-mirrors -- --hf-only           # sync Hugging Face Parquet + .leaf only
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDocument } from "../src/core/parser";
import { initInterleafWasm } from "../src/core/wasm-bridge";

const R2_BASE = "https://interleaf.bible/library";
const GH_REPO = "dpshde/interleaf-library";
const HF_REPO = "dpshade22/open-bible-commentaries";

interface R2BookShard {
  readonly path: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly sha256: string;
}

interface R2Pack {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly path?: string;
  readonly sha256?: string;
  readonly books?: Record<string, R2BookShard>;
}

interface R2Catalog {
  readonly version: number;
  readonly updatedAt: string;
  readonly totals: {
    readonly packs: number;
    readonly files: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly chains: number;
    readonly rawBytes: number;
  };
  readonly packs: readonly R2Pack[];
}

function isPublicDomain(license: string): boolean {
  return /(?:public domain|\bcc0\b)/i.test(license) && !/cc by/i.test(license);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as T;
}

async function mapConcurrent<T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
      while (true) {
        const i = cursor++;
        if (i >= items.length) return;
        await fn(items[i]);
      }
    }),
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const dryRun = args.includes("--dry-run");
  const githubOnly = args.includes("--github-only");
  const hfOnly = args.includes("--hf-only");
  const tagArg = args.find((a) => a.startsWith("--tag="))?.slice("--tag=".length) ?? null;

  const r2 = await fetchJson<R2Catalog>(`${R2_BASE}/catalog.json`);
  const [ghCat, hfCat] = await Promise.all([
    fetchJson<{ totals?: R2Catalog["totals"] }>(`https://raw.githubusercontent.com/${GH_REPO}/main/catalog.json`).catch(() => null),
    fetchJson<{ totals?: R2Catalog["totals"] }>(`https://huggingface.co/datasets/${HF_REPO}/raw/main/catalog.json`).catch(() => null),
  ]);

  const sig = (t?: Partial<R2Catalog["totals"]> | null): string =>
    t ? `${t.packs}p/${t.notes}n/${t.xrefs}x/${t.chains}c` : "missing";
  const r2Sig = sig(r2.totals);
  const ghSig = sig(ghCat?.totals);
  const hfSig = sig(hfCat?.totals);

  console.log(`Live mirror parity: R2=${r2Sig} | GitHub=${ghSig} | HuggingFace=${hfSig}`);
  if (checkOnly) {
    if (r2Sig !== ghSig || r2Sig !== hfSig) {
      console.error("DRIFT DETECTED across Open .leaf Library mirrors. Run `mise run pipe:sync-mirrors` to reconcile.");
      process.exit(1);
    }
    console.log("All 3 Open .leaf Library mirrors are in exact parity.");
    return;
  }

  await initInterleafWasm();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-mirror-sync-"));
  const rawDir = path.join(workDir, "raw");
  const stageDir = path.join(workDir, "stage");
  const pdDir = path.join(workDir, "pd");
  const fullDir = path.join(workDir, "full");
  const hfDir = path.join(workDir, "hf");
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(stageDir, { recursive: true });
  fs.mkdirSync(pdDir, { recursive: true });
  fs.mkdirSync(fullDir, { recursive: true });
  fs.mkdirSync(path.join(hfDir, "data"), { recursive: true });

  try {
    // 1. Download and SHA-256 verify every file from live R2
    const jobs: Array<{ rel: string; sha256?: string }> = [];
    for (const p of r2.packs) {
      if (p.path) jobs.push({ rel: p.path, sha256: p.sha256 });
      if (p.books) {
        for (const info of Object.values(p.books)) jobs.push({ rel: info.path, sha256: info.sha256 });
      }
    }
    await mapConcurrent(jobs, 12, async (job) => {
      const res = await fetch(`${R2_BASE}/${job.rel}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${job.rel}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      if (job.sha256 && sha !== job.sha256) throw new Error(`SHA-256 mismatch for ${job.rel}`);
      const dest = path.join(rawDir, job.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    });
    console.log(`Downloaded and SHA-256 verified ${jobs.length} files from R2.`);

    // 2. Stage canonical layout + WASM parse verification + JSONL extraction for Parquet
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

    for (const p of r2.packs) {
      const pd = isPublicDomain(p.license);
      if (p.path) fs.copyFileSync(path.join(rawDir, p.path), path.join(fullDir, `${p.id}.leaf`));

      const entries: Array<{ src: string; rel: string; bk: string | null; r2Path: string; notes: number; xrefs: number; chains: number }> =
        p.kind === "single"
          ? [{ src: path.join(rawDir, p.path!), rel: `leaf/${p.id}.leaf`, bk: null, r2Path: p.path!, notes: p.notes, xrefs: p.xrefs, chains: p.chains }]
          : Object.entries(p.books ?? {}).map(([bk, info]) => ({
              src: path.join(rawDir, info.path),
              rel: `leaf/${p.id}/${bk}.leaf`,
              bk,
              r2Path: info.path,
              notes: info.notes,
              xrefs: info.xrefs,
              chains: info.chains,
            }));

      const booksOut: Record<string, unknown> = {};
      let packBytes = 0;
      for (const e of entries) {
        const buf = fs.readFileSync(e.src);
        const sha = crypto.createHash("sha256").update(buf).digest("hex");
        shaLines.push(`${sha}  ${e.rel}`);
        packBytes += buf.length;
        totalFiles++;

        for (const base of [stageDir, hfDir, ...(pd ? [pdDir] : [])]) {
          const dst = path.join(base, e.rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, buf);
        }

        const doc = parseDocument(buf.toString("utf8"));
        const errs = doc.diagnostics.filter((d) => d.severity === "error");
        if (errs.length > 0) throw new Error(`Parse error in ${e.rel}: ${errs[0].message}`);

        for (const a of doc.artifacts) {
          if (a.kind === "note") {
            notesOut.write(JSON.stringify({
              pack_id: p.id, category: p.category, work_title: p.shortTitle,
              book: extractBook(a.ref) || e.bk || "", ref: a.ref, by: a.blame.by,
              tags: [...a.tags], inline_refs: [...a.inlineRefs], text: a.text,
              license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: a.line,
            }) + "\n");
            noteRows++;
          } else if (a.kind === "xref") {
            xrefsOut.write(JSON.stringify({
              pack_id: p.id, category: p.category, work_title: p.shortTitle,
              from_book: extractBook(a.from) || e.bk || "", from_ref: a.from, to_ref: a.to,
              bidirectional: a.bidirectional, rel: a.rel, by: a.blame.by,
              license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: a.line,
            }) + "\n");
            xrefRows++;
          }
        }
        for (const c of doc.chains) {
          chainsOut.write(JSON.stringify({
            pack_id: p.id, category: p.category, work_title: p.shortTitle,
            name: c.name, refs: [...c.refs], rel: c.rel, by: c.blame.by,
            license: p.license, public_domain: pd, leaf_path: e.rel, leaf_line: c.line,
          }) + "\n");
          chainRows++;
        }

        if (e.bk) {
          booksOut[e.bk] = { path: e.rel, r2Path: e.r2Path, notes: e.notes, xrefs: e.xrefs, chains: e.chains, rawBytes: buf.length, sha256: sha };
        }
      }

      outPacks.push({
        id: p.id, category: p.category, title: p.title, shortTitle: p.shortTitle,
        author: p.author, by: p.by, description: p.description, license: p.license,
        licenseUrl: p.licenseUrl, publicDomain: pd, upstreamUrl: p.upstreamUrl,
        kind: p.kind, notes: p.notes, xrefs: p.xrefs, chains: p.chains, rawBytes: packBytes,
        ...(p.kind === "single"
          ? { path: `leaf/${p.id}.leaf`, r2Path: p.path, sha256: p.sha256 }
          : { bookCount: Object.keys(booksOut).length, r2FullPath: p.path, books: booksOut }),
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
      sourceSnapshot: r2.updatedAt,
      format: "interleaf (.leaf) Part I v1.0-rc1",
      specUrl: "https://github.com/dpshde/interleaf/blob/main/SPEC.md",
      totals: {
        packs: outPacks.length,
        publicDomainPacks: outPacks.filter((p) => p.publicDomain).length,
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
    for (const dir of [stageDir, hfDir]) {
      fs.writeFileSync(path.join(dir, "catalog.json"), catText);
      fs.writeFileSync(path.join(dir, "SHA256SUMS.txt"), shaText);
    }

    console.log(`WASM-verified ${totalFiles} files (${noteRows} notes, ${xrefRows} xrefs, ${chainRows} chains; 0 errors).`);
    if (dryRun) {
      console.log("--dry-run complete; skipping GitHub and Hugging Face pushes.");
      return;
    }

    // 3. Sync GitHub repo dpshde/interleaf-library
    if (!hfOnly) {
      const ghDir = path.join(workDir, "gh-clone");
      execFileSync("gh", ["repo", "clone", GH_REPO, ghDir, "--", "--depth", "1"], { stdio: "inherit" });
      fs.rmSync(path.join(ghDir, "leaf"), { recursive: true, force: true });
      fs.cpSync(path.join(stageDir, "leaf"), path.join(ghDir, "leaf"), { recursive: true });
      fs.writeFileSync(path.join(ghDir, "catalog.json"), catText);
      fs.writeFileSync(path.join(ghDir, "SHA256SUMS.txt"), shaText);
      const status = execFileSync("git", ["-C", ghDir, "status", "--porcelain"], { encoding: "utf8" }).trim();
      if (status) {
        execFileSync("git", ["-C", ghDir, "add", "leaf", "catalog.json", "SHA256SUMS.txt"], { stdio: "inherit" });
        execFileSync("git", ["-C", ghDir, "commit", "-m", `Sync Open .leaf Library from R2 (${outPacks.length} packs, ${noteRows} notes, ${xrefRows} xrefs)`], { stdio: "inherit" });
        execFileSync("git", ["-C", ghDir, "push", "origin", "main"], { stdio: "inherit" });
      } else {
        console.log(`GitHub ${GH_REPO} already up to date.`);
      }
      if (tagArg) {
        const relDir = path.join(workDir, "rel");
        fs.mkdirSync(relDir, { recursive: true });
        for (const f of ["LICENSE", "LICENSES.md", "CITATION.cff", "README.md"]) {
          const src = path.join(ghDir, f);
          if (fs.existsSync(src)) {
            if (f !== "README.md") {
              fs.copyFileSync(src, path.join(pdDir, f));
              fs.copyFileSync(src, path.join(fullDir, f));
            }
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
        execFileSync("tar", ["-C", ghDir, "-czf", path.join(relDir, `interleaf-library-${tagArg}-all.tar.gz`), "README.md", "LICENSE", "LICENSES.md", ...extraGhFiles, "catalog.json", "SHA256SUMS.txt", "leaf"], { env });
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
          "--notes", `Synced from live R2 snapshot (${outPacks.length} packs, ${totalFiles} files, ${noteRows} notes, ${xrefRows} xrefs, ${chainRows} chains).`,
        ], { stdio: "inherit" });
      }
    }

    // 4. Sync Hugging Face dataset dpshade22/open-bible-commentaries (Parquet + .leaf)
    if (!githubOnly) {
      if (!process.env.HF_TOKEN && !fs.existsSync(path.join(os.homedir(), ".cache/huggingface/token"))) {
        throw new Error("Hugging Face sync requires HF_TOKEN env var or `hf auth login` (~/.cache/huggingface/token). Pass --github-only to skip HF.");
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
        ("text", pa.string()), ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
    "xrefs": pa.schema([
        ("pack_id", pa.string()), ("category", pa.string()), ("work_title", pa.string()),
        ("from_book", pa.string()), ("from_ref", pa.string()), ("to_ref", pa.string()),
        ("bidirectional", pa.bool_()), ("rel", pa.string()), ("by", pa.string()),
        ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
    "chains": pa.schema([
        ("pack_id", pa.string()), ("category", pa.string()), ("work_title", pa.string()),
        ("name", pa.string()), ("refs", pa.list_(pa.string())), ("rel", pa.string()),
        ("by", pa.string()), ("license", pa.string()), ("public_domain", pa.bool_()),
        ("leaf_path", pa.string()), ("leaf_line", pa.int32()),
    ]),
}
for name, schema in schemas.items():
    rows = [json.loads(line) for line in open(os.path.join(jsonl_dir, f"{name}.jsonl"), encoding="utf-8")]
    pq.write_table(pa.Table.from_pylist(rows, schema=schema), os.path.join(hf_dir, "data", f"{name}-00000-of-00001.parquet"), compression="zstd", compression_level=9)
api = HfApi()
for fname in ["README.md", "LICENSE", "LICENSES.md"]:
    api.hf_hub_download(repo_id=repo_id, repo_type="dataset", filename=fname, local_dir=hf_dir)
with tempfile.TemporaryDirectory() as tmp_cache:
    for cfg, exp in [("notes", exp_n), ("xrefs", exp_x), ("chains", exp_c)]:
        ds = load_dataset(hf_dir, cfg, split="train", cache_dir=tmp_cache)
        assert len(ds) == exp, f"{cfg}: expected {exp}, got {len(ds)}"
commit = api.upload_folder(folder_path=hf_dir, repo_id=repo_id, repo_type="dataset", commit_message=f"Sync Open .leaf Library from R2 ({exp_n} notes, {exp_x} xrefs, {exp_c} chains)")
print("HF synced:", commit.commit_url)
`;
      execFileSync(
        "mise",
        ["x", "uv@0.13.10", "--", "uv", "run", "--with", "pyarrow", "--with", "datasets", "--with", "huggingface_hub", "python", "-c", pyScript, jsonlDir, hfDir, HF_REPO, String(noteRows), String(xrefRows), String(chainRows)],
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
