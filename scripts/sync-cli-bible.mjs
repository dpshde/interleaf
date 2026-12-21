#!/usr/bin/env node
/**
 * Packs the public-domain Berean Standard Bible (BSB) verse text and chapter
 * paragraph/heading/poetry layout from `src/data/corpus.json` into a compact,
 * deterministic gzip archive (`cli/internal/bible/bsb.dat.gz`, ~1.26 MB)
 * embedded directly in the offline `interleaf` Go CLI/TUI.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const corpusPath = path.join(rootDir, "src", "data", "corpus.json");
const outPath = path.join(rootDir, "cli", "internal", "bible", "bsb.dat.gz");

const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));
const verseMap = new Map();
for (const row of corpus.verses) {
  const ref = String(row[0] || "").trim();
  const bsb = String(row[1] || "").replace(/[\t\r\n]+/g, " ").trim();
  if (ref && bsb) {
    verseMap.set(ref, bsb);
  }
}

const lines = [];
const emitted = new Set();

for (const [chRef, blocks] of Object.entries(corpus.chapterLayout || {})) {
  lines.push(`C\t${chRef}`);
  for (const b of blocks) {
    if (b.kind === "heading" && b.text) {
      lines.push(`H\t${String(b.text).replace(/[\t\r\n]+/g, " ").trim()}`);
    } else if (b.kind === "para" && Array.isArray(b.verses) && b.verses.length > 0) {
      const tag = b.poetry ? "Q" : "P";
      lines.push(`${tag}\t${b.verses.join(",")}`);
      for (const vRef of b.verses) {
        const text = verseMap.get(vRef);
        if (text && !emitted.has(vRef)) {
          lines.push(`V\t${vRef}\t${text}`);
          emitted.add(vRef);
        }
      }
    }
  }
}

// Emit any remaining verses not referenced by chapterLayout
for (const [vRef, text] of verseMap.entries()) {
  if (!emitted.has(vRef)) {
    lines.push(`V\t${vRef}\t${text}`);
  }
}

const raw = Buffer.from(lines.join("\n") + "\n", "utf8");
const gz = zlib.gzipSync(raw, { level: 9 });
// Zero out gzip mtime bytes (bytes 4..7) and OS byte (byte 9 = 255) for deterministic builds
gz[4] = 0;
gz[5] = 0;
gz[6] = 0;
gz[7] = 0;
gz[9] = 255;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, gz);
console.log(
  `Wrote ${path.relative(rootDir, outPath)} (${verseMap.size} verses, ${(raw.length / 1024).toFixed(0)} KB raw -> ${(gz.length / 1024).toFixed(0)} KB gz)`,
);
