/**
 * Builds and hydrates static Library QL edge shards into `public/ql-shards/*.gzbin`
 * so Cloudflare Workers Static Assets (`env.ASSETS`) serves:
 *   1. Per-book BSB+KJV+Strong's TSV slices (`corpus/books/<BOOK>.tsv.gzbin`) + full fallback (`global/corpus-bsb-strongs.tsv.gzbin`)
 *   2. Original-language lexicon (`lexicon/strongs.json.gzbin`) & 66 per-book interlinears (`interlinear/<BOOK>.json.gzbin`)
 *   3. Library catalog, chapter index, global chains/xrefs, and all 1,338 per-chapter `.leaf` shards
 *      (copied locally from `exports/r2-*-stage` when present, or hydrated from live `/library/*`
 *       when `INTERLEAF_BUNDLE_SHARDS=1` during Cloudflare Workers Builds).
 *
 * Uses `.gzbin` extension so Cloudflare Static Assets treats files as opaque gzipped bytes without
 * automatic CDN transcoding or extension stripping.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { INTERLEAF_LIBRARY_COMMIT_SHA } from "./library-contract.mjs";

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function gzipDeterministic(buf, level = 6) {
  const gz = zlib.gzipSync(buf, { level });
  if (gz.length >= 10) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 3;
  }
  return gz;
}

function fetchRawGzipBytes(urlStr, agent, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      urlStr,
      {
        agent,
        headers: {
          "Accept-Encoding": "gzip",
          "User-Agent": "interleaf-build-hydrator/1.0",
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          fetchRawGzipBytes(nextUrl, agent, timeoutMs).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} for ${urlStr}`));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
            resolve(buf);
          } else {
            resolve(gzipDeterministic(buf, 6));
          }
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Timeout fetching ${urlStr}`));
    });
    req.on("error", reject);
  });
}

export async function syncQlShards(rootDir, publicDir) {
  const outRoot = path.join(publicDir, "ql-shards");
  ensureDir(outRoot);

  const tmpDir = path.join(rootDir, ".tmp");
  ensureDir(tmpDir);

  // 1. Offline build of per-book corpus TSVs + lexicon + interlinear from tracked `src/data/*.json`
  const corpusJsonPath = path.join(rootDir, "src/data/corpus.json");
  const alignJsonPath = path.join(rootDir, "src/data/strongs-align.json");
  const lexJsonPath = path.join(rootDir, "src/data/strongs-lexicon.json");

  if (fs.existsSync(corpusJsonPath) && fs.existsSync(alignJsonPath) && fs.existsSync(lexJsonPath)) {
    const stampPath = path.join(tmpDir, "ql-corpus.sha256");
    const h = crypto.createHash("sha256");
    for (const p of [corpusJsonPath, alignJsonPath, lexJsonPath]) {
      h.update(path.basename(p));
      h.update("\0");
      h.update(fs.readFileSync(p));
      h.update("\0");
    }
    const expectedStamp = h.digest("hex");
    const existingStamp = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, "utf8").trim() : "";
    const fullOutPath = path.join(outRoot, "global/corpus-bsb-strongs.tsv.gzbin");
    const lexOutPath = path.join(outRoot, "lexicon/strongs.json.gzbin");

    if (existingStamp !== expectedStamp || !fs.existsSync(fullOutPath) || !fs.existsSync(lexOutPath)) {
      const t0 = Date.now();
      const corpusRaw = JSON.parse(fs.readFileSync(corpusJsonPath, "utf8"));
      const alignRaw = JSON.parse(fs.readFileSync(alignJsonPath, "utf8"));
      const lexRaw = JSON.parse(fs.readFileSync(lexJsonPath, "utf8"));

      ensureDir(path.join(outRoot, "global"));
      ensureDir(path.join(outRoot, "corpus/books"));
      ensureDir(path.join(outRoot, "lexicon"));
      ensureDir(path.join(outRoot, "interlinear"));

      const allTsvLines = [];
      const tsvByBook = new Map();
      const verseTextByRef = new Map();

      for (const [ref, bsb, kjv, ents, strongs] of corpusRaw.verses) {
        const cleanBsb = (bsb || "").replace(/[\t\r\n]+/g, " ");
        const cleanKjv = (kjv || "").replace(/[\t\r\n]+/g, " ");
        const line = `${ref}\t${cleanBsb}\t${cleanKjv}\t${(strongs || []).join(",")}\t${(ents || []).join("|")}`;
        allTsvLines.push(line);
        const book = ref.split(".")[0];
        let bArr = tsvByBook.get(book);
        if (!bArr) {
          bArr = [];
          tsvByBook.set(book, bArr);
        }
        bArr.push(line);
        verseTextByRef.set(ref, { bsb: bsb || "", kjv: kjv || "" });
      }

      fs.writeFileSync(fullOutPath, gzipDeterministic(Buffer.from(`${allTsvLines.join("\n")}\n`, "utf8"), 6));
      for (const [book, lines] of tsvByBook) {
        fs.writeFileSync(
          path.join(outRoot, `corpus/books/${book}.tsv.gzbin`),
          gzipDeterministic(Buffer.from(`${lines.join("\n")}\n`, "utf8"), 6),
        );
      }

      const countsByCode = new Map();
      const samplesByCode = new Map();
      const interlinearByBook = new Map();

      for (const [ref, tokens] of Object.entries(alignRaw.verses)) {
        const book = ref.split(".")[0];
        let bookMap = interlinearByBook.get(book);
        if (!bookMap) {
          bookMap = {};
          interlinearByBook.set(book, bookMap);
        }
        const text = verseTextByRef.get(ref);
        bookMap[ref] = {
          bsb: text?.bsb ?? "",
          kjv: text?.kjv ?? "",
          tokens,
        };
        const seenInVerse = new Set();
        for (const [, code] of tokens) {
          countsByCode.set(code, (countsByCode.get(code) ?? 0) + 1);
          if (!seenInVerse.has(code)) {
            seenInVerse.add(code);
            let arr = samplesByCode.get(code);
            if (!arr) {
              arr = [];
              samplesByCode.set(code, arr);
            }
            if (arr.length < 8) arr.push(ref);
          }
        }
      }

      const enrichedLexicon = {
        version: 1,
        source: lexRaw.source,
        count: lexRaw.lexicon.length,
        entries: lexRaw.lexicon.map(([code, lemma, translit, gloss, definition, derivation]) => [
          code,
          lemma,
          translit,
          gloss,
          definition,
          derivation,
          countsByCode.get(code) ?? 0,
          samplesByCode.get(code) ?? [],
        ]),
      };
      fs.writeFileSync(lexOutPath, gzipDeterministic(Buffer.from(JSON.stringify(enrichedLexicon), "utf8"), 6));

      for (const [book, verses] of interlinearByBook) {
        const payload = {
          version: 1,
          book,
          source: alignRaw.source,
          verseCount: Object.keys(verses).length,
          verses,
        };
        fs.writeFileSync(
          path.join(outRoot, `interlinear/${book}.json.gzbin`),
          gzipDeterministic(Buffer.from(JSON.stringify(payload), "utf8"), 6),
        );
      }

      fs.writeFileSync(stampPath, `${expectedStamp}\n`);
      console.log(
        `Built static QL corpus/language shards in ${Date.now() - t0}ms (${tsvByBook.size} book TSVs, ${lexRaw.lexicon.length} lexicon entries, ${interlinearByBook.size} interlinear books)`,
      );
    }
  }

  // 2. Hydrate library catalog, chapter index, global chains/xrefs, and 1,338 chapter shards into `public/ql-shards/`
  const localExports = process.env.INTERLEAF_EXPORTS_DIR
    ? path.resolve(process.env.INTERLEAF_EXPORTS_DIR)
    : path.join(rootDir, "exports");
  const localChDir = path.join(localExports, "r2-chapters-stage/chapters");
  const localGlobalDir = path.join(localExports, "r2-global-stage/global");
  const localCatalogGz = path.join(localExports, "r2-stage/catalog.json.gz");

  let copiedChapters = 0;
  if (fs.existsSync(path.join(localChDir, "index.json.gz"))) {
    const t0 = Date.now();
    ensureDir(path.join(outRoot, "chapters"));
    ensureDir(path.join(outRoot, "global"));
    if (fs.existsSync(localCatalogGz)) {
      fs.copyFileSync(localCatalogGz, path.join(outRoot, "catalog.json.gzbin"));
    }
    for (const gf of ["chains.leaf.gz", "xrefs-typed.leaf.gz"]) {
      const src = path.join(localGlobalDir, gf);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(outRoot, "global", gf.replace(/\.gz$/, ".gzbin")));
      }
    }
    for (const name of fs.readdirSync(localChDir)) {
      if (!name.endsWith(".gz")) continue;
      fs.copyFileSync(path.join(localChDir, name), path.join(outRoot, "chapters", name.replace(/\.gz$/, ".gzbin")));
      copiedChapters++;
    }
    console.log(`Staged ${copiedChapters} local chapter/index QL shards into public/ql-shards/ in ${Date.now() - t0}ms`);
    return;
  }

  // In Cloudflare Workers Builds / fresh clones without local `exports/`, hydrate directly from live `/library/*`
  const shouldBundleRemote =
    process.env.INTERLEAF_OFFLINE !== "1" && process.env.INTERLEAF_SKIP_SHARD_HYDRATE !== "1";
  if (!shouldBundleRemote) return;

  const existingIdxBin = path.join(outRoot, "chapters/index.json.gzbin");
  const origin = (process.env.INTERLEAF_LIBRARY_CACHE_ORIGIN || "https://interleaf.bible").replace(/\/+$/, "");
  const concurrency = 96;
  const agent = new https.Agent({ keepAlive: true, maxSockets: concurrency });
  const t0 = Date.now();

  try {
    ensureDir(path.join(outRoot, "chapters"));
    ensureDir(path.join(outRoot, "global"));

    const [catGz, idxGz, chainsGz, xrefsGz] = await Promise.all([
      fetchRawGzipBytes(`${origin}/library/catalog.json`, agent),
      fetchRawGzipBytes(`${origin}/library/chapters/index.json`, agent),
      fetchRawGzipBytes(`${origin}/library/global/chains.leaf`, agent),
      fetchRawGzipBytes(`${origin}/library/global/xrefs-typed.leaf`, agent),
    ]);

    const idxSha = crypto
      .createHash("sha256")
      .update(INTERLEAF_LIBRARY_COMMIT_SHA)
      .update("\0")
      .update(idxGz)
      .digest("hex");
    const hydrateStampPath = path.join(tmpDir, "ql-chapters.sha256");
    if (
      fs.existsSync(existingIdxBin) &&
      fs.existsSync(hydrateStampPath) &&
      fs.readFileSync(hydrateStampPath, "utf8").trim() === idxSha
    ) {
      return;
    }

    fs.writeFileSync(path.join(outRoot, "catalog.json.gzbin"), catGz);
    fs.writeFileSync(existingIdxBin, idxGz);
    fs.writeFileSync(path.join(outRoot, "global/chains.leaf.gzbin"), chainsGz);
    fs.writeFileSync(path.join(outRoot, "global/xrefs-typed.leaf.gzbin"), xrefsGz);

    const idxJson = JSON.parse(zlib.gunzipSync(idxGz).toString("utf8"));
    const chapterKeys = Object.keys(idxJson.chapters || {});
    let cursor = 0;
    let downloaded = 0;

    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < chapterKeys.length) {
        const ch = chapterKeys[cursor++];
        if (!ch) break;
        const dest = path.join(outRoot, `chapters/${ch}.leaf.gzbin`);
        const gz = await fetchRawGzipBytes(`${origin}/library/chapters/${ch}.leaf`, agent);
        await fs.promises.writeFile(dest, gz);
        downloaded++;
      }
    });
    await Promise.all(workers);
    fs.writeFileSync(hydrateStampPath, `${idxSha}\n`);
    console.log(
      `Hydrated ${downloaded} chapter shards + global QL indexes from ${origin} into public/ql-shards/ in ${Date.now() - t0}ms`,
    );
  } catch (err) {
    console.warn(
      `Warning: remote QL shard hydration skipped (${err instanceof Error ? err.message : String(err)}); Worker will fall back to R2.`,
    );
  } finally {
    agent.destroy();
  }
}
