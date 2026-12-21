import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  extractBsbChapterTargets,
  formatBsbPassageContext,
  parseBsbBookJson,
} from "../src/core/bsb-grounding.js";
import { assertZeroProsePlan, compileAndVerifyCapture } from "../src/core/compiler.js";
import { extractNoteDateIso, isStandaloneMetadataDateLine } from "../src/core/date.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import type { ZeroProseSpanPlan } from "../src/core/types.js";
import { buildZeroProseRoutingSchema } from "../src/core/zero-prose-schema.js";
import {
  buildDeterministicFallbackPlan,
  createVerbatimSpans,
  maskCanonicalRefs,
  scanCanonicalRefs,
  splitRawSegments,
  splitRawSegmentsWithParagraphs,
} from "../src/core/verbatim.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);

describe("Interleaf Capture — Zero-Mutation & Filtering Proofs", () => {
  test("zero-prose JSON schema contains zero prose keys", async () => {
    const spans = await createVerbatimSpans(
      ["Romans 8:1", "No condemnation in Christ"],
      "text",
      engine,
    );
    const schema = buildZeroProseRoutingSchema(spans, engine);
    expect(assertZeroProsePlan(schema)).toEqual([]);
  });

  test("preserves exact verbatim SHA-256 bytes and filters non-Scripture clutter", async () => {
    const lines = [
      "Oct 19, 2026 - Sunday Morning",
      "Romans 8:1",
      "Forensic acquittal: no condemnation in Christ Jesus.",
      "cf. John 3:18",
      "The older brother's resentment shows you can be lost inside the Father's house too.",
      "God is faithful even when life feels heavy.",
      "Buy coffee filters after church",
    ];
    const spans = await createVerbatimSpans(lines, "text", engine);
    const plan: ZeroProseSpanPlan = {
      s0: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "metadata_date_title" },
      s1: { kind: "header", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s2: { kind: "note", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s3: { kind: "xref", ref: "ROM.8.1", to_ref: "JHN.3.18", rel: "parallel", confidence: "high", filter_reason: "none" },
      s4: { kind: "note", ref: "LUK.15.25-32", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s5: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "too_broad_no_unique_ref" },
      s6: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "non_scripture_clutter" },
    };

    const res = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "verified",
      dateIso: "2026-12-19",
      humanActor: "human:dylan",
      aiActor: "ai:cf-gemma-4-26b",
      tag: "#capture",
    });

    expect(res.proof.passed).toBe(true);
    expect(res.proof.byteIdentityVerified).toBe(true);
    expect(res.proof.spanConservationVerified).toBe(true);
    expect(res.proof.leafCheckPassed).toBe(true);
    expect(res.proof.fmtIdempotent).toBe(true);

    expect(res.blocks.map((b) => b.ref)).toEqual(["ROM.8.1", "LUK.15.25-32"]);
    expect(res.blocks[1].inferredAnchor).toBe(true);
    expect(res.filtered.map((f) => f.span.id)).toEqual([0, 5, 6]);

    // Clutter never leaks into `.leaf`, while the note's written date (`2026-10-19`) stamps header & artifacts
    // and verification keeps the capture/verification date (`2026-12-19`).
    expect(res.dateIso).toBe("2026-10-19");
    expect(res.detectedNoteDate).toBe("2026-10-19");
    expect(res.leafDocument).not.toContain("Oct 19, 2026");
    expect(res.leafDocument).not.toContain("Buy coffee filters");
    expect(res.leafDocument).not.toContain("God is faithful");
    expect(res.leafDocument).toContain("date 2026-10-19");
    expect(res.leafDocument).toContain("xref -> JHN.3.18");
    expect(res.leafDocument).toContain("verified human:dylan 2026-12-19, date 2026-10-19");
  });

  test("100% non-Scripture page emits zero blocks and passes leaf check", async () => {
    const spans = await createVerbatimSpans(
      ["Buy olive oil and oats", "Call Mom before 6pm", "God is faithful in hard seasons"],
      "text",
      engine,
    );
    const plan: ZeroProseSpanPlan = {
      s0: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "non_scripture_clutter" },
      s1: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "non_scripture_clutter" },
      s2: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "too_broad_no_unique_ref" },
    };

    const res = await compileAndVerifyCapture(spans, plan, engine, { mode: "human" });
    expect(res.blocks).toHaveLength(0);
    expect(res.leafFragment).toBe("");
    expect(res.filtered).toHaveLength(3);
    expect(res.proof.passed).toBe(true);
    expect(res.proof.leafCheckPassed).toBe(true);
  });

  test("blocks adversarial prose injection and rejects out-of-bounds v11n refs (E004)", async () => {
    const spans = await createVerbatimSpans(
      ["Romans 8:1", "Original untouched margin note."],
      "text",
      engine,
    );

    // Attack 1: Rogue router smuggles prose string
    const rogueProse = {
      s0: { kind: "header", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s1: { kind: "note", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none", text: "Rewritten summary!" },
    } as unknown as ZeroProseSpanPlan;
    const r1 = await compileAndVerifyCapture(spans, rogueProse, engine, { mode: "pending" });
    expect(r1.proof.zeroProseViolations.length).toBeGreaterThan(0);
    expect(r1.fallbackUsed).toBe(true);
    expect(r1.leafDocument).toContain("Original untouched margin note.");
    expect(r1.leafDocument).not.toContain("Rewritten summary!");

    // Attack 2: Out-of-bounds verse ROM.8.99
    const badRefPlan: ZeroProseSpanPlan = {
      s0: { kind: "header", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s1: { kind: "note", ref: "ROM.8.99", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
    };
    const r2 = await compileAndVerifyCapture(spans, badRefPlan, engine, { mode: "pending" });
    expect(r2.proof.invalidRefsRejected).toContain("ROM.8.99");
    expect(r2.proof.leafCheckPassed).toBe(true);
    expect(r2.filtered.map((f) => f.span.id)).toEqual([1]);
  });

  test("supports verse vs chapter precision toggle and diacritic-safe ref scanning", async () => {
    expect(scanCanonicalRefs("Phílippians 2:5-8", engine)).toEqual(["PHP.2.5-8"]);
    expect(scanCanonicalRefs("cf.John 3:18", engine)).toEqual(["JHN.3.18"]);

    const sentences = splitRawSegments(
      "Verse 1 opens with no condemnation in Christ. Verse 28 anchors everything in God's purpose.",
      "voice",
    );
    const spans = await createVerbatimSpans(sentences, "voice", engine);
    const plan: ZeroProseSpanPlan = {
      s0: { kind: "note", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s1: { kind: "note", ref: "ROM.8.28", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
    };

    const verseRes = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "human",
      precision: "verse",
      chapterHint: "ROM.8",
    });
    expect(verseRes.blocks.map((b) => b.ref)).toEqual(["ROM.8.1", "ROM.8.28"]);

    const chapRes = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "human",
      precision: "chapter",
      chapterHint: "ROM.8",
    });
    expect(chapRes.blocks.map((b) => b.ref)).toEqual(["ROM.8"]);
    expect(chapRes.blocks[0].noteSpans).toHaveLength(2);
    expect(chapRes.proof.passed).toBe(true);
  });

  test("offline deterministic fallback anchors explicit headings and filters unanchored lines", async () => {
    const spans = await createVerbatimSpans(
      ["Unanchored diary line", "Psalm 23:1", "The Lord is my shepherd", "cf. John 10:11"],
      "text",
      engine,
    );
    const fallback = buildDeterministicFallbackPlan(spans, engine, null);
    const res = await compileAndVerifyCapture(spans, fallback, engine, { mode: "human" });
    expect(res.filtered.map((f) => f.span.id)).toEqual([0]);
    expect(res.blocks.map((b) => b.ref)).toEqual(["PSA.23.1"]);
    expect(res.blocks[0].xrefs[0].toRef).toBe("JHN.10.11");
    expect(res.proof.passed).toBe(true);
  });

  test("regression: natural multi-paragraph reflection starting with 'I just finished 1 Samuel 13 and 14.'", async () => {
    const input = `I just finished 1 Samuel 13 and 14.

The thing that most stands out to me is probably the contrast between Saul and his son, Jonathan. It seems like Saul is quite prideful in his position. The vow that he made seems to have been made by himself without consulting with the Lord. And then Jonathan unintentionally breaking the vow, makes me think this even more. Jonathan literally says, "It may be that the Lord will work for us. Nothing can hinder the Lord from saving by many or by few." I'm also impressed by Jonathan's armor bear and his loyalty

The last verse of 14 literally says, "And when Saul saw any strong man or valiant man, he attached him to himself." Seems like Saul finds his comfort and power in worldly strength of men rather than the strength of the Lord.

Saul is honestly a bit perplexing to me lol`;

    expect(scanCanonicalRefs("I just finished 1 Samuel 13 and 14.", engine)).toEqual(["1SA.13-14"]);
    const segments = splitRawSegments(input, "lines");
    // Multi-sentence quote stays intact inside one span!
    expect(segments.some((s) => s.includes("It may be that the Lord will work for us. Nothing can hinder"))).toBe(true);

    const spans = await createVerbatimSpans(segments, "text", engine);
    const fallback = buildDeterministicFallbackPlan(spans, engine, null);
    const res = await compileAndVerifyCapture(spans, fallback, engine, { mode: "human" });

    expect(res.blocks.length).toBeGreaterThan(0);
    expect(res.blocks[0].ref).toBe("1SA.13-14");
    expect(res.proof.passed).toBe(true);
    expect(res.proof.byteIdentityVerified).toBe(true);
    expect(res.proof.leafCheckPassed).toBe(true);

    // Multi-sentence intro line must NOT be swallowed as a header
    const shortSpans = await createVerbatimSpans(
      ["I just finished 1 Samuel 13 and 14. Saul is so prideful."],
      "text",
      engine,
    );
    const shortRes = await compileAndVerifyCapture(
      shortSpans,
      buildDeterministicFallbackPlan(shortSpans, engine, null),
      engine,
      { mode: "human" },
    );
    expect(shortRes.blocks).toHaveLength(1);
    expect(shortRes.blocks[0].ref).toBe("1SA.13-14");
    expect(shortRes.leafDocument).toContain("Saul is so prideful.");
  });

  test("BSB grounding connects reflection thoughts to exact verses offline without entity false positives", async () => {
    const input = `I just finished 1 Samuel 13 and 14.

The thing that most stands out to me is probably the contrast between Saul and his son, Jonathan. It seems like Saul is quite prideful in his position. The vow that he made seems to have been made by himself without consulting with the Lord. And then Jonathan unintentionally breaking the vow, makes me think this even more. Jonathan literally says, "It may be that the Lord will work for us. Nothing can hinder the Lord from saving by many or by few." I'm also impressed by Jonathan's armor bear and his loyalty

The last verse of 14 literally says, "And when Saul saw any strong man or valiant man, he attached him to himself." Seems like Saul finds his comfort and power in worldly strength of men rather than the strength of the Lord.

Saul is honestly a bit perplexing to me lol`;

    const sampleBsb = parseBsbBookJson({
      verses: [
        ["1SA.13.22", "So on the day of battle not a sword or spear could be found in the hands of the troops with Saul and Jonathan; only Saul and his son Jonathan had weapons.", ["Saul", "Jonathan"]],
        ["1SA.14.6", "Jonathan said to the young man bearing his armor, “Come, let us cross over to the outpost of these uncircumcised men. Perhaps the LORD will work on our behalf. Nothing can hinder the LORD from saving, whether by many or by few.”", ["Jonathan"]],
        ["1SA.14.7", "His armor-bearer replied, “Do all that is in your heart. Go ahead; I am with you heart and soul.”", []],
        ["1SA.14.24", "Now the men of Israel were in distress that day, for Saul had placed the troops under an oath, saying, “Cursed is the man who eats any food before evening, before I have taken vengeance on my enemies.” So none of the troops tasted any food.", ["Israel", "Saul"]],
        ["1SA.14.27", "Jonathan, however, had not heard that his father had charged the people with the oath. So he reached out the end of the staff in his hand, dipped it into the honeycomb, and put his hand to his mouth; and his eyes brightened.", ["Jonathan"]],
        ["1SA.14.52", "And the war with the Philistines was fierce for all the days of Saul. So whenever he noticed any strong or brave man, Saul would enlist him.", ["Philistines", "Saul"]],
      ],
    });

    const segments = splitRawSegmentsWithParagraphs(input, "lines");
    // Cohesive self-contained thoughts: dependent continuations stay attached ("It seems...", "The vow that he made...",
    // "And then... makes me think this even more.", "Seems like...") while standalone quotes & observations split cleanly.
    expect(segments).toHaveLength(6);
    expect(segments[1].text).toContain("contrast between Saul and his son, Jonathan.");
    expect(segments[1].text).toContain("And then Jonathan unintentionally breaking the vow, makes me think this even more.");
    expect(segments[2].text).toContain("Nothing can hinder the Lord from saving by many or by few.\"");
    expect(segments[3].text).toBe("I'm also impressed by Jonathan's armor bear and his loyalty");
    expect(segments[4].text).toContain("The last verse of 14 literally says");
    expect(segments[4].text).toContain("Seems like Saul finds his comfort and power");

    const spans = await createVerbatimSpans(
      segments.map((s) => s.text),
      "text",
      engine,
      segments.map((s) => ({ paragraph: s.paragraph })),
    );
    expect(extractBsbChapterTargets(spans, engine, null)).toEqual([
      { book: "1SA", chapter: 13 },
      { book: "1SA", chapter: 14 },
    ]);
    expect(formatBsbPassageContext(sampleBsb)).toContain("1SA.14.6:");

    const plan = buildDeterministicFallbackPlan(spans, engine, null, sampleBsb);
    expect(plan.s0.kind).toBe("header");
    expect(plan.s1.ref).toBe("1SA.13-14"); // cohesive 4-sentence synthesis stays on 1SA.13-14 (never orphaned)
    expect(plan.s2.ref).toBe("1SA.14.6");
    expect(plan.s3.ref).toBe("1SA.14.7");
    expect(plan.s4.ref).toBe("1SA.14.52");

    const res = await compileAndVerifyCapture(spans, plan, engine, { mode: "human", bsbVerses: sampleBsb });
    expect(res.proof.passed).toBe(true);
    expect(res.proof.byteIdentityVerified).toBe(true);
    expect(res.blocks.map((b) => b.ref)).toEqual(["1SA.13-14", "1SA.14.6", "1SA.14.7", "1SA.14.52"]);

    // Even if a user inserts manual line breaks before a dependent continuation ("And then..."),
    // offline BSB grounding must NOT strand it on a separate verse card.
    const manualLines = [
      "I just finished 1 Samuel 13 and 14.",
      "The vow that he made seems to have been made by himself without consulting with the Lord.",
      "And then Jonathan unintentionally breaking the vow, makes me think this even more.",
    ];
    const manualSpans = await createVerbatimSpans(manualLines, "text", engine);
    const manualPlan = buildDeterministicFallbackPlan(manualSpans, engine, null, sampleBsb);
    expect(manualPlan.s1.ref).toBe("1SA.13-14");
    expect(manualPlan.s2.ref).toBe("1SA.13-14");
  });

  test("defensive guard preserves self-referencing xref quotes as verbatim notes", async () => {
    const spans = await createVerbatimSpans(
      ["Jonathan literally says, \"Nothing can hinder the Lord from saving by many or by few.\""],
      "text",
      engine,
    );
    const plan: ZeroProseSpanPlan = {
      s0: { kind: "xref", ref: "1SA.14.6", to_ref: "1SA.14.6", rel: "quotes", confidence: "high", filter_reason: "none" },
    };
    const res = await compileAndVerifyCapture(spans, plan, engine, { mode: "human" });
    expect(res.blocks).toHaveLength(1);
    expect(res.blocks[0].ref).toBe("1SA.14.6");
    expect(res.blocks[0].noteSpans).toHaveLength(1);
    expect(res.proof.passed).toBe(true);
  });

  test("extracts standalone, arrow, multi-ref, relation-typed, and empty-ref AI xrefs cleanly", async () => {
    const lines = [
      "Romans 8:1",
      "No condemnation in Christ Jesus!",
      "-> John 3:18",
      "ct. Romans 5:12",
      "cf. Rom 5:1, Gal 2:16",
      "Paul is echoing the peace with God theme from Romans 5:1.",
    ];
    const spans = await createVerbatimSpans(lines, "text", engine);

    // Offline deterministic check: `-> John 3:18` must NOT hijack heading, `ct.` gets `contrasts`,
    // `cf. Rom 5:1, Gal 2:16` keeps BOTH refs, and `ROM.5.1` upgrades from `see` to `alludes` without duplicating.
    const offPlan = buildDeterministicFallbackPlan(spans, engine, null);
    const offRes = await compileAndVerifyCapture(spans, offPlan, engine, { mode: "human" });
    expect(offRes.blocks).toHaveLength(1);
    expect(offRes.blocks[0].ref).toBe("ROM.8.1");
    expect(offRes.blocks[0].xrefs.map((x) => [x.toRef, x.rel])).toEqual([
      ["JHN.3.18", "see"],
      ["ROM.5.12", "contrasts"],
      ["ROM.5.1", "alludes"],
      ["GAL.2.16", "see"],
    ]);
    expect(offRes.proof.passed).toBe(true);

    // Defensive AI recovery: if an LLM emits `kind: "xref"` with `ref: ""`, compiler anchors it to `lastActiveRef`
    const missingRefAiPlan: ZeroProseSpanPlan = {
      s0: { kind: "header", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s1: { kind: "note", ref: "ROM.8.1", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s2: { kind: "xref", ref: "", to_ref: "JHN.3.18", rel: "see", confidence: "high", filter_reason: "none" },
      s3: { kind: "xref", ref: "", to_ref: "ROM.5.12", rel: "see", confidence: "high", filter_reason: "none" },
      s4: { kind: "xref", ref: "", to_ref: "ROM.5.1", rel: "see", confidence: "high", filter_reason: "none" },
      s5: { kind: "note", ref: "ROM.8.1", to_ref: "ROM.5.1", rel: "alludes", confidence: "high", filter_reason: "none" },
    };
    const aiRes = await compileAndVerifyCapture(spans, missingRefAiPlan, engine, { mode: "human" });
    expect(aiRes.filtered).toHaveLength(0);
    expect(aiRes.blocks[0].xrefs.map((x) => [x.toRef, x.rel])).toEqual([
      ["JHN.3.18", "see"],
      ["ROM.5.12", "contrasts"],
      ["ROM.5.1", "alludes"],
      ["GAL.2.16", "see"],
    ]);
    expect(aiRes.proof.passed).toBe(true);
  });

  test("stamps human authorship with via mediation proposed blame by default and direct verified human blame when turned off", async () => {
    const spans = await createVerbatimSpans(["Romans 8:1", "No condemnation in Christ Jesus."], "text", engine);
    const plan = buildDeterministicFallbackPlan(spans, engine, null);

    // Default offline: `by human:dylan` + `via tool:capture` -> truthful human author + `proposed` review status
    const proposedRes = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "pending",
      humanActor: "human:dylan",
      aiActor: "tool:capture",
    });
    expect(proposedRes.proof.passed).toBe(true);
    expect(proposedRes.proof.diagnostics).toEqual([]);
    const parsedProposed = engine.parse(proposedRes.leafDocument);
    expect(parsedProposed.artifacts).toHaveLength(1);
    expect(parsedProposed.artifacts[0].blame.by).toBe("human:dylan");
    expect(parsedProposed.artifacts[0].blame.actorKind).toBe("human");
    expect(parsedProposed.artifacts[0].blame.via).toBe("tool:capture");
    expect(parsedProposed.artifacts[0].blame.status).toBe("proposed");

    // AI-assisted: `by human:dylan` + `via ai:cf-gemma-4-26b` -> truthful human author + `proposed` review status
    const aiViaRes = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "pending",
      humanActor: "human:dylan",
      aiActor: "ai:cf-gemma-4-26b",
    });
    expect(aiViaRes.proof.passed).toBe(true);
    const parsedAiVia = engine.parse(aiViaRes.leafDocument);
    expect(parsedAiVia.artifacts[0].blame.by).toBe("human:dylan");
    expect(parsedAiVia.artifacts[0].blame.via).toBe("ai:cf-gemma-4-26b");
    expect(parsedAiVia.artifacts[0].blame.status).toBe("proposed");

    // Opt-out: direct human attribution (`blame.status === "verified"`, no `via`)
    const directRes = await compileAndVerifyCapture(spans, plan, engine, {
      mode: "human",
      humanActor: "human:dylan",
      aiActor: "tool:capture",
    });
    expect(directRes.proof.passed).toBe(true);
    const parsedDirect = engine.parse(directRes.leafDocument);
    expect(parsedDirect.artifacts).toHaveLength(1);
    expect(parsedDirect.artifacts[0].blame.status).toBe("verified");
    expect(parsedDirect.artifacts[0].blame.by).toBe("human:dylan");
    expect(parsedDirect.artifacts[0].blame.via).toBeUndefined();
  });

  test("extracts handwritten/typed note dates into .leaf header and artifact brackets (AI + offline + title fallback)", async () => {
    // 1. Separate corner date line ("Highview - Luke 24" + "12/20/2026")
    const lines = [
      "Highview - Luke 24",
      "12/20/2026",
      "- Peter's shame -> Faith at the tomb",
      "He shut their eyes to get to their hearts",
    ];
    const spans = await createVerbatimSpans(lines, "supernote_ink", engine);
    const aiPlan: ZeroProseSpanPlan = {
      s0: { kind: "header", ref: "LUK.24", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s1: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "metadata_date_title" },
      s2: { kind: "note", ref: "LUK.24.12", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
      s3: { kind: "note", ref: "LUK.24.16", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
    };

    const aiRes = await compileAndVerifyCapture(spans, aiPlan, engine, {
      mode: "pending",
      dateIso: "2026-12-21",
      humanActor: "human:reader",
      aiActor: "ai:cf-gemma-4-26b",
      title: "HV 12-20",
      tag: "#capture",
    });
    expect(aiRes.proof.passed).toBe(true);
    expect(aiRes.dateIso).toBe("2026-12-20");
    expect(aiRes.detectedNoteDate).toBe("2026-12-20");
    expect(aiRes.leafDocument).toContain("\ndate 2026-12-20\n");
    expect(aiRes.leafDocument).toContain("[by human:reader, via ai:cf-gemma-4-26b, date 2026-12-20]");
    expect(aiRes.leafDocument).not.toContain("2026-12-21");
    expect(aiRes.leafDocument).not.toContain("12/20/2026");

    // Offline fallback also filters the standalone "12/20/2026" line instead of leaking it as a note!
    const offPlan = buildDeterministicFallbackPlan(spans, engine, null);
    expect(offPlan.s0.kind).toBe("header");
    expect(offPlan.s1.kind).toBe("filter");
    expect(offPlan.s1.filter_reason).toBe("metadata_date_title");
    const offRes = await compileAndVerifyCapture(spans, offPlan, engine, {
      mode: "pending",
      dateIso: "2026-12-21",
      title: "HV 12-20",
    });
    expect(offRes.proof.passed).toBe(true);
    expect(offRes.dateIso).toBe("2026-12-20");
    expect(offRes.leafDocument).not.toContain("12/20/2026");
    expect(offRes.leafDocument).toContain("\ndate 2026-12-20\n");

    // 2. Single-line header with passage + date ("Highview - Luke 4 - 12/20/2026" must not eat `12` as `LUK.4-12`!)
    expect(scanCanonicalRefs("Highview - Luke 4 - 12/20/2026", engine)).toEqual(["LUK.4"]);
    const mergedSpans = await createVerbatimSpans(
      ["Highview - Luke 4 - 12/20/2026", "Man shall not live on bread alone."],
      "text",
      engine,
    );
    const mergedPlan = buildDeterministicFallbackPlan(mergedSpans, engine, null);
    expect(mergedPlan.s0).toMatchObject({ kind: "header", ref: "LUK.4" });
    const mergedRes = await compileAndVerifyCapture(mergedSpans, mergedPlan, engine, {
      mode: "pending",
      dateIso: "2026-12-21",
    });
    expect(mergedRes.proof.passed).toBe(true);
    expect(mergedRes.dateIso).toBe("2026-12-20");
    expect(mergedRes.leafDocument).toContain("@LUK.4");
    expect(mergedRes.leafDocument).toContain("date 2026-12-20");

    // 3. Title/filename fallback when no date appears in note text ("HV 12-20" & Supernote "20261220_101532")
    const undatedSpans = await createVerbatimSpans(
      ["Luke 24:12", "- Peter's shame -> Faith at the tomb"],
      "supernote_ink",
      engine,
    );
    const titleFallbackRes = await compileAndVerifyCapture(
      undatedSpans,
      buildDeterministicFallbackPlan(undatedSpans, engine, null),
      engine,
      { mode: "pending", dateIso: "2026-12-21", title: "HV 12-20" },
    );
    expect(titleFallbackRes.proof.passed).toBe(true);
    expect(titleFallbackRes.dateIso).toBe("2026-12-20");
    expect(titleFallbackRes.detectedNoteDate).toBe("2026-12-20");

    // Year rollover: "HV 12-20" captured on 2027-01-03 resolves to 2026-12-20 (not future 2027-12-20)
    const rolloverRes = await compileAndVerifyCapture(
      undatedSpans,
      buildDeterministicFallbackPlan(undatedSpans, engine, null),
      engine,
      { mode: "pending", dateIso: "2027-01-03", title: "HV 12-20" },
    );
    expect(rolloverRes.dateIso).toBe("2026-12-20");

    // Written note date overrides filename date when both exist
    const overrideSpans = await createVerbatimSpans(
      ["Highview - Luke 24", "12/18/2026", "- Peter's shame -> Faith at the tomb"],
      "supernote_ink",
      engine,
    );
    const overrideRes = await compileAndVerifyCapture(
      overrideSpans,
      buildDeterministicFallbackPlan(overrideSpans, engine, null),
      engine,
      { mode: "pending", dateIso: "2026-12-21", title: "HV 12-20" },
    );
    expect(overrideRes.dateIso).toBe("2026-12-18");
  });

  test("preserves per-section dates in multi-day captures and rejects Bible-ref/prose false positives", async () => {
    const maskRefs = (t: string) => maskCanonicalRefs(t, engine);
    const extract = (s: string, opts: { hyphen?: boolean; compact?: boolean } = {}) =>
      extractNoteDateIso(s, {
        referenceDateIso: "2026-12-21",
        maskRefs,
        allowYearlessSlash: true,
        allowYearlessHyphen: opts.hyphen ?? false,
        allowCompactYmd: opts.compact ?? false,
      });

    // Supported date formats
    expect(extract("2026-12-20")).toBe("2026-12-20");
    expect(extract("12/20/2026")).toBe("2026-12-20");
    expect(extract("12 / 20 / 2026")).toBe("2026-12-20");
    expect(extract("12/20/26")).toBe("2026-12-20");
    expect(extract("20/12/2026")).toBe("2026-12-20");
    expect(extract("20.12.2026")).toBe("2026-12-20");
    expect(extract("Dec. 20th, 2026")).toBe("2026-12-20");
    expect(extract("20 Dec 2026")).toBe("2026-12-20");
    expect(extract("Dec 20")).toBe("2026-12-20");
    expect(extract("20261220_101532", { compact: true })).toBe("2026-12-20");
    expect(extract("HV 12-20", { hyphen: true })).toBe("2026-12-20");

    // Strict false-positive rejection (Scripture ranges, versions, fractions, invalid calendar dates, range titles)
    expect(extract("Luke 12-20", { hyphen: true })).toBeNull();
    expect(extract("1 Samuel 13-14", { hyphen: true })).toBeNull();
    expect(extract("Romans 8:1-2", { hyphen: true })).toBeNull();
    expect(extract("Notes 1-3", { hyphen: true })).toBeNull();
    expect(extract("Pages 2-5", { hyphen: true })).toBeNull();
    expect(extract("Sermon 1-2", { hyphen: true })).toBeNull();
    expect(extract("Release v0.2.2")).toBeNull();
    expect(extract("3/4 of the crowd left")).toBeNull();
    expect(extract("2026-02-29")).toBeNull(); // 2026 is not a leap year
    expect(extract("2024-02-29")).toBe("2024-02-29");
    expect(extract("04/31/2026")).toBeNull();
    expect(isStandaloneMetadataDateLine("On 12/20/2026 Peter's shame turned to faith at the tomb.", { referenceDateIso: "2026-12-21", maskRefs })).toBe(false);

    // Historical dates mentioned inside regular note prose MUST NOT hijack the note's date
    const proseDateSpans = await createVerbatimSpans(
      ["Romans 1:17", "In Oct 31, 1999 (or back on 12/25/2020) we remembered justification by faith."],
      "text",
      engine,
    );
    const proseDateRes = await compileAndVerifyCapture(
      proseDateSpans,
      buildDeterministicFallbackPlan(proseDateSpans, engine, null),
      engine,
      { mode: "human", dateIso: "2026-12-21", title: "Study Capture" },
    );
    expect(proseDateRes.detectedNoteDate).toBeNull();
    expect(proseDateRes.dateIso).toBe("2026-12-21");

    // Multi-date capture (Dec 13 then Dec 20, including two entries on the same verse)
    const multiSpans = await createVerbatimSpans(
      [
        "Dec 13, 2026",
        "Luke 24:12",
        "First reflection on Peter running to the tomb.",
        "Dec 20, 2026",
        "Luke 24:12",
        "Second reflection: Peter's shame -> Faith at the tomb.",
        "cf. John 20:3",
      ],
      "text",
      engine,
    );
    const multiPlan = buildDeterministicFallbackPlan(multiSpans, engine, null);
    const multiRes = await compileAndVerifyCapture(multiSpans, multiPlan, engine, {
      mode: "pending",
      dateIso: "2026-12-21",
    });
    expect(multiRes.proof.passed).toBe(true);
    expect(multiRes.proof.byteIdentityVerified).toBe(true);
    expect(multiRes.dateIso).toBe("2026-12-20");
    expect(multiRes.leafDocument).toContain("date 2026-12-13");
    expect(multiRes.leafDocument).toContain("date 2026-12-20");
    expect(multiRes.leafDocument).toContain("xref -> JHN.20.3 [by human:reader, via tool:capture, date 2026-12-20]");
  });
});
