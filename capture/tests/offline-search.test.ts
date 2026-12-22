import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { compileAndVerifyCapture } from "../src/core/compiler.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import {
  applyOfflineSearchToPlan,
  countVerseContentOverlap,
  createOfflineSearchEngine,
  decodeIlpackToSearchTsv,
} from "../src/core/offline-search.js";
import {
  buildDeterministicFallbackPlan,
  createVerbatimSpans,
  scanCanonicalRefs,
  splitRawSegmentsWithParagraphs,
} from "../src/core/verbatim.js";

const WASM_PATH = path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm");
const wasmBytes = fs.readFileSync(WASM_PATH);
const engine = getSyncInterleaf(wasmBytes);

// Locate real ILPK + search pack inside the same interleaf repo (`public/data` after sync:agentic)
const SIBLING_CANDIDATES = [
  path.resolve(import.meta.dir, "../../public/data"),
];
const siblingDataDir = SIBLING_CANDIDATES.find(
  (d) => fs.existsSync(path.join(d, "corpus-web.ilpack.br")) && fs.existsSync(path.join(d, "search-pack.json.br")),
);

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function encodeStr(s: string): number[] {
  const b = Array.from(new TextEncoder().encode(s));
  return [...encodeVarint(b.length), ...b];
}

function buildSyntheticIlpack(): Uint8Array {
  const body: number[] = [
    ...encodeVarint(1), // 1 book
    ...encodeStr("ROM"),
    ...encodeVarint(1), // 1 entity (skipped)
    ...encodeStr("Paul"),
    ...encodeVarint(2), // 2 verses
    0, ...encodeVarint(8), ...encodeVarint(1),
    0, ...encodeVarint(8), ...encodeVarint(28),
    ...encodeStr("Therefore, there is now no condemnation for those who are in Christ Jesus."),
    ...encodeVarint(0), // KJV identical flag
    ...encodeStr("And we know that God works all things together for the good of those who love Him."),
    ...encodeStr("And we know that all things work together for good to them that love God."),
  ];
  const out = new Uint8Array(10 + body.length);
  out.set([0x49, 0x4c, 0x50, 0x4b, 1, 1], 0);
  new DataView(out.buffer).setUint32(6, body.length, true);
  out.set(body, 10);
  return out;
}

describe("offline v6-Det ILPK decoder and overlap guards", () => {
  test("decodes synthetic ILPK v1 binary into exact 3-column search TSV", () => {
    const tsv = decodeIlpackToSearchTsv(buildSyntheticIlpack());
    const lines = tsv.split("\n");
    expect(lines.length).toBe(2);
    expect(lines[0]).toBe(
      "ROM.8.1\tTherefore, there is now no condemnation for those who are in Christ Jesus.\tTherefore, there is now no condemnation for those who are in Christ Jesus.",
    );
    expect(lines[1]).toContain("ROM.8.28\tAnd we know that God works all things together");
    expect(lines[1]).toContain("\tAnd we know that all things work together for good");
  });

  test("rejects malformed ILPK headers cleanly", () => {
    expect(() => decodeIlpackToSearchTsv(new Uint8Array([1, 2, 3]))).toThrow(/truncated/);
    expect(() => decodeIlpackToSearchTsv(new Uint8Array(20))).toThrow(/invalid magic/);
  });

  test("content overlap guard separates genuine verse quotes from vague devotionals", () => {
    expect(
      countVerseContentOverlap(
        "God is faithful even when life feels heavy.",
        "If we confess our sins, He is faithful and just to forgive us our sins.",
      ),
    ).toBe(1);
    expect(
      countVerseContentOverlap(
        "Nothing can hinder the Lord from saving by many or by few",
        "Nothing can hinder the LORD from saving, whether by many or by few.",
      ),
    ).toBeGreaterThanOrEqual(4);
  });

  test("voice pivot splitter preserves exact verbatim substrings on unpunctuated transcripts", () => {
    const raw =
      "thinking about the prodigal son father ran to meet him while he was still a long way off and also no condemnation in Christ Jesus oh and buy coffee filters after church";
    const segs = splitRawSegmentsWithParagraphs(raw, "voice");
    expect(segs.length).toBe(3);
    for (const seg of segs) {
      expect(raw.includes(seg.text)).toBe(true);
    }
  });
});

if (siblingDataDir) {
  const corpusRaw = zlib.brotliDecompressSync(fs.readFileSync(path.join(siblingDataDir, "corpus-web.ilpack.br")));
  const packRaw = zlib.brotliDecompressSync(fs.readFileSync(path.join(siblingDataDir, "search-pack.json.br")));

  describe("offline 31k-verse v6-Det integration (real ILPK + SearchPackV3)", () => {
    test("decodes real 31k-verse ILPK, places zero-ref voice thoughts, extracts inline xref, and filters errands with 100% SHA-256 identity", async () => {
      const tsv = decodeIlpackToSearchTsv(new Uint8Array(corpusRaw));
      const tsvLines = tsv.split("\n");
      expect(tsvLines.length).toBe(31086);
      expect(tsvLines[0].startsWith("GEN.1.1\t")).toBe(true);

      const searchEngine = await createOfflineSearchEngine(wasmBytes, tsv, new Uint8Array(packRaw));
      expect(searchEngine.verseCount).toBe(31086);

      // 1. Unpunctuated zero-ref voice dump -> 3 exact verses + 1 filtered errand
      const voiceRaw =
        "thinking about the prodigal son father ran to meet him while he was still a long way off and also no condemnation in Christ Jesus and also nothing can hinder the Lord from saving by many or by few oh and buy coffee filters after church";
      const segs = splitRawSegmentsWithParagraphs(voiceRaw, "voice");
      const spans = await createVerbatimSpans(
        segs.map((s) => s.text),
        "voice",
        engine,
        segs.map((s) => ({ paragraph: s.paragraph })),
      );
      const basePlan = buildDeterministicFallbackPlan(spans, engine);
      const { plan } = applyOfflineSearchToPlan(spans, basePlan, engine, searchEngine);
      const compiled = await compileAndVerifyCapture(spans, plan, engine, {
        mode: "pending",
        precision: "verse",
        humanActor: "human:dylan",
        aiActor: "tool:capture",
        tag: "#voice",
        title: "Voice Note",
      });

      expect(compiled.proof.passed).toBe(true);
      expect(compiled.proof.byteIdentityVerified).toBe(true);
      expect(compiled.proof.leafCheckPassed).toBe(true);
      const refs = compiled.blocks.map((b) => b.ref);
      expect(refs).toContain("LUK.15.20");
      expect(refs).toContain("ROM.8.1");
      expect(refs).toContain("1SA.14.6");
      expect(compiled.filtered.map((f) => f.span.rawText).join(" ")).toContain("buy coffee filters");

      // 2. Unreferenced inline Xref extraction without AI
      const xrefInput = `I just finished reading 1 Samuel 13 and 14.
Jonathan literally says nothing can hinder the Lord from saving by many or by few, which reminds me of David telling Goliath that the battle belongs to the Lord.`;
      const xSpans = await createVerbatimSpans(
        splitRawSegmentsWithParagraphs(xrefInput, "lines").map((s) => s.text),
        "text",
        engine,
      );
      const xBase = buildDeterministicFallbackPlan(xSpans, engine);
      const xUpgraded = applyOfflineSearchToPlan(xSpans, xBase, engine, searchEngine);
      const xCompiled = await compileAndVerifyCapture(xSpans, xUpgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
      });
      expect(xCompiled.proof.passed).toBe(true);
      const samBlock = xCompiled.blocks.find((b) => b.ref === "1SA.14.6");
      expect(samBlock).toBeDefined();
      expect(samBlock?.xrefs.some((x) => x.toRef === "1SA.17.47")).toBe(true);

      // 3. Noise & vague devotionals -> 0 false positives
      const noiseLines = [
        "Buy coffee filters after church",
        "Remember to email Mark about Tuesday's meeting",
        "God is faithful even when life feels heavy.",
        "Prayer is really important every day.",
        "I should read my Bible more consistently this week.",
      ];
      const nSpans = await createVerbatimSpans(noiseLines, "text", engine);
      const nBase = buildDeterministicFallbackPlan(nSpans, engine);
      const nUpgraded = applyOfflineSearchToPlan(nSpans, nBase, engine, searchEngine);
      const nCompiled = await compileAndVerifyCapture(nSpans, nUpgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
      });
      expect(nCompiled.blocks.length).toBe(0);
      expect(nCompiled.filtered.length).toBe(5);

      // 3b. Cross-translation paraphrase regression (ESV "establishes our steps" vs BSB "determines his steps")
      const paraphraseInput =
        "Plans are good, but ultimately it's God who establishes our steps. We have a tendency to over-index on planning for tomorrow, we want control. However, God calls for us to not worry about tomorrow, it has enough worries for itself. We must trust His control of our lives more than our own.";
      const pSegs = splitRawSegmentsWithParagraphs(paraphraseInput, "lines");
      const pSpans = await createVerbatimSpans(
        pSegs.map((s) => s.text),
        "text",
        engine,
        pSegs.map((s) => ({ paragraph: s.paragraph })),
      );
      const pBase = buildDeterministicFallbackPlan(pSpans, engine);
      const pUpgraded = applyOfflineSearchToPlan(pSpans, pBase, engine, searchEngine);
      const pCompiled = await compileAndVerifyCapture(pSpans, pUpgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
      });
      expect(pCompiled.proof.passed).toBe(true);
      const pRefs = pCompiled.blocks.map((b) => b.ref);
      expect(pRefs).toContain("PRO.16.9");
      expect(pRefs).toContain("MAT.6.34");

      // 4. Chapter-scoped sermon note refinement (1 Cor 10)
      const sermonLines = [
        "1 Corinthians 10",
        "Conscience matters but is not master",
        "Are you in sin? Tempted to sin? Don't go.",
        "Bring every decision under scrutiny - Does this bring glory to God?",
        "We like laws, but laws don't require faith. Can ≠ Should",
      ];
      const sSpans = await createVerbatimSpans(sermonLines, "supernote_ink", engine);
      const sBase = buildDeterministicFallbackPlan(sSpans, engine);
      const sUpgraded = applyOfflineSearchToPlan(sSpans, sBase, engine, searchEngine);
      const sCompiled = await compileAndVerifyCapture(sSpans, sUpgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
      });
      expect(sCompiled.proof.passed).toBe(true);
      const sRefs = sCompiled.blocks.map((b) => b.ref);
      expect(sRefs).toContain("1CO.10.29");
      expect(sRefs).toContain("1CO.10.13");
      expect(sRefs).toContain("1CO.10.31");
      // Abstract takeaway safely stays on chapter 1CO.10 rather than guessing wrong
      expect(sRefs).toContain("1CO.10");
    });

    test("with il-bert-q8-v1 extract pack loaded, filters non-Scripture clutter under active refs and routes paraphrases as xrefs", async () => {
      const extractPackPath = path.resolve(import.meta.dir, "../../src/data/extract-pack.json.br");
      if (!fs.existsSync(extractPackPath)) return;
      const extractRaw = zlib.brotliDecompressSync(fs.readFileSync(extractPackPath));
      const tsv = decodeIlpackToSearchTsv(new Uint8Array(corpusRaw));
      const mlEngine = await createOfflineSearchEngine(
        wasmBytes,
        tsv,
        new Uint8Array(packRaw),
        new Uint8Array(extractRaw),
      );
      expect(mlEngine.extractPackLoaded).toBe(true);

      // User's exact Romans 8:1 + coffee filters + Sent from my reMarkable capture
      const rawLines = [
        "Romans 8:1",
        "Forensic acquittal: no condemnation in Christ Jesus.",
        "cf. John 3:18",
        "Buy coffee filters after church",
        "Sent from my reMarkable",
      ];
      const spans = await createVerbatimSpans(rawLines, "remarkable_text", engine);
      const base = buildDeterministicFallbackPlan(spans, engine);
      const upgraded = applyOfflineSearchToPlan(spans, base, engine, mlEngine);
      const compiled = await compileAndVerifyCapture(spans, upgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
        humanActor: "human:dylan",
        aiActor: "tool:capture",
      });
      expect(compiled.proof.passed).toBe(true);
      expect(compiled.proof.byteIdentityVerified).toBe(true);
      expect(compiled.blocks.length).toBe(1);
      expect(compiled.blocks[0].ref).toBe("ROM.8.1");
      expect(compiled.blocks[0].noteSpans.map((s) => s.rawText)).toEqual([
        "Forensic acquittal: no condemnation in Christ Jesus.",
      ]);
      expect(compiled.blocks[0].xrefs.some((x) => x.toRef === "JHN.3.18")).toBe(true);
      const filteredText = compiled.filtered.map((f) => f.span.rawText).join(" | ");
      expect(filteredText).toContain("Buy coffee filters after church");
      expect(filteredText).toContain("Sent from my reMarkable");

      // Unmarked inline paraphrase + bare paraphrase-as-xref under Romans 8
      const paraLines = [
        "Romans 8",
        "Paul's confidence isn't wishful thinking — he who began a good work in you will carry it on to completion.",
        "The fear of man lays a snare",
      ];
      const pSpans = await createVerbatimSpans(paraLines, "text", engine);
      const pBase = buildDeterministicFallbackPlan(pSpans, engine);
      const pUpgraded = applyOfflineSearchToPlan(pSpans, pBase, engine, mlEngine);
      const pCompiled = await compileAndVerifyCapture(pSpans, pUpgraded.plan, engine, {
        mode: "pending",
        precision: "verse",
        humanActor: "human:dylan",
        aiActor: "tool:capture",
      });
      expect(pCompiled.proof.passed).toBe(true);
      expect(pCompiled.proof.byteIdentityVerified).toBe(true);
      const romBlk = pCompiled.blocks.find((b) => b.ref === "ROM.8");
      expect(romBlk).toBeDefined();
      expect(romBlk?.xrefs.some((x) => x.toRef === "PHP.1.6")).toBe(true);
      expect(romBlk?.xrefs.some((x) => x.toRef === "PRO.29.25")).toBe(true);
      // Original paraphrase text is preserved verbatim on @ROM.8 right above its paired xref!
      expect(romBlk?.noteSpans.some((s) => s.rawText === "The fear of man lays a snare")).toBe(true);
      expect(pCompiled.leafFragment.indexOf("The fear of man lays a snare")).toBeLessThan(
        pCompiled.leafFragment.indexOf("xref -> PRO.29.25"),
      );
      // Zero scattered parroted note created on PRO.29.25!
      expect(pCompiled.blocks.some((b) => b.ref === "PRO.29.25")).toBe(false);

      // Spoken `<Book> chapter <N>` / `verse number <V>` refs, self-scope xref suppression, and short-slogan guard
      expect(
        scanCanonicalRefs("Luke chapter 24 and Luke chapter 19 verse number 10 and Isaiah chapter 53.", engine),
      ).toEqual(["LUK.24", "LUK.19.10", "ISA.53"]);
      const sloganSpans = await createVerbatimSpans(["I believe in Jesus.", "I believe he rose again."], "text", engine);
      const sloganUp = applyOfflineSearchToPlan(sloganSpans, {}, engine, mlEngine);
      const sloganCompiled = await compileAndVerifyCapture(sloganSpans, sloganUp.plan, engine, {
        mode: "pending",
        precision: "verse",
      });
      expect(sloganCompiled.blocks.length).toBe(0);
    });
  });
}
