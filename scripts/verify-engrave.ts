import { parseDocument, type MarkArtifact } from "../src/core/parser";
import { expandRefToVerses } from "../src/core/bible";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { PRESETS } from "../src/core/presets";
import { VERSE_BY_REF } from "../src/demo-provider";
import {
  buildEngravedLeafSlice,
  buildEngraveFileBase,
  buildEngraveSourceData,
  DEFAULT_ENGRAVE_OPTIONS,
  formatNoteProvenance,
  resolveCardPalette,
  type EngraveOptions,
} from "../src/engrave/model";
import {
  fallbackTextMeasurer,
  layoutEngravedDeck,
  parseNoteBlocks,
  tokenizeNoteInline,
} from "../src/engrave/layout";
import {
  embedLeafInContainer,
  embedLeafInPng,
  extractLeafFromContainer,
  extractLeafFromPng,
} from "../src/engrave/png-meta";
import { buildStoreZip, crc32 } from "../src/engrave/zip";
import {
  engraveScriptureLabelJson,
  engraveScriptureLabelSvg,
  initScriptureLabelWasm,
  SCRIPTURE_LABEL_THEMES,
  SCRIPTURE_LABEL_TITLE,
  sliceLeafForScriptureLabel,
} from "../src/engrave/scripture-label-wasm";
import { demoStudyProvider } from "../src/demo-provider";

let assertions = 0;
function assert(cond: unknown, msg: string): void {
  assertions++;
  if (!cond) throw new Error(`ENGRAVE CHECK FAIL: ${msg}`);
}

await initInterleafWasm();

// 1. CRC32 & Store-ZIP verification
const encoder = new TextEncoder();
assert(crc32(encoder.encode("123456789")) === 0xcbf43926, "CRC32 standard test vector must match 0xCBF43926");

const f1 = encoder.encode("interleaf-card-1-png-bytes");
const f2 = encoder.encode("interleaf-card-2-png-bytes-longer");
const zipBytes = buildStoreZip([
  { name: "card-01.png", data: f1 },
  { name: "card-02.png", data: f2 },
]);
const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
assert(dv.getUint32(0, true) === 0x04034b50, "ZIP must start with local file header PK\\x03\\x04");
assert(dv.getUint32(zipBytes.byteLength - 22, true) === 0x06054b50, "ZIP must end with EOCD PK\\x05\\x06");
assert(dv.getUint16(zipBytes.byteLength - 12, true) === 2, "ZIP EOCD must record 2 entries");

// Verify first stored payload is byte-exact inside local entry
const nameLen1 = dv.getUint16(26, true);
const extracted1 = zipBytes.subarray(30 + nameLen1, 30 + nameLen1 + f1.byteLength);
assert(
  new TextDecoder().decode(extracted1) === "interleaf-card-1-png-bytes",
  "ZIP stored entry 1 must extract byte-for-byte",
);

// 2. Palette contrast & theme tokens (3 signature Uncut Washi grounds, default Vermilion)
assert(DEFAULT_ENGRAVE_OPTIONS.theme === "vermilion", "Default Engraver theme must be Vermilion");
assert(resolveCardPalette("paper").bg === "#FAF8F1", "Paper theme uses DESIGN.md Fold White");
assert(resolveCardPalette("ink").bg === "#1B1A18", "Ink theme uses DESIGN.md Matte Sumi Ink");
assert(resolveCardPalette("vermilion").bg === "#C33D29", "Vermilion theme uses DESIGN.md Vermilion Kozo");

// 3. Parse Romans 8 preset and build marks lookup
const preset = PRESETS[0];
const doc = parseDocument(preset.source);
const marksByVerse = new Map<string, MarkArtifact[]>();
for (const a of doc.artifacts) {
  if (a.kind !== "mark") continue;
  for (const vr of expandRefToVerses(a.ref)) {
    const list = marksByVerse.get(vr) ?? [];
    list.push(a);
    marksByVerse.set(vr, list);
  }
}

// 4. Single note extraction & inline highlight spans
const rom81Note = doc.artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1-2");
assert(rom81Note && rom81Note.kind === "note", "Preset must contain @ROM.8.1-2 note");

const singleData = buildEngraveSourceData({
  doc,
  marksByVerse,
  verseLookup: VERSE_BY_REF,
  translation: "BSB",
  mode: "note",
  targetNoteId: rom81Note.id,
  targetChapter: "ROM.8",
  includeAi: false,
});
assert(singleData.selectedNote?.ref === "ROM.8.1-2", "Selected note must match targetNoteId");
assert(singleData.selectedNote?.verses.length === 2, "ROM.8.1-2 should hydrate 2 BSB verses");
assert(
  (singleData.selectedNote?.verses[0]?.spans.length ?? 0) >= 1,
  "ROM.8.1 should carry inline blue highlight span for 'no condemnation'",
);
assert(
  singleData.selectedNote?.tags.includes("#justification"),
  "Selected note should retain #justification tag",
);

// 5. Strict human-AI provenance formatting (DESIGN.md)
const humanProv = formatNoteProvenance(
  { by: "human:dylan", actorKind: "human", date: "2026-12-15", status: "verified", verifiedBy: null, verifiedDate: null },
  "human:dylan",
  "2026-12-15",
  true,
);
assert(humanProv.authorText === "dylan" && !humanProv.authorText.includes("human:") && humanProv.aiBadge === null, "Human author renders without human: prefix and without AI badge");

const spacedHumanProv = formatNoteProvenance(
  { by: "human:Dylan Shade", actorKind: "human", date: "2026-12-20", status: "verified", verifiedBy: null, verifiedDate: null },
  "human:Dylan Shade",
  "2026-12-20",
  true,
);
assert(
  spacedHumanProv.authorText === "Dylan Shade" && spacedHumanProv.aiBadge === null,
  `Spaced human author renders cleanly on engraved card (got ${spacedHumanProv.authorText})`,
);

const aiProposedProv = formatNoteProvenance(
  { by: "ai:gemini-4-neon", actorKind: "ai", date: null, status: "proposed", verifiedBy: null, verifiedDate: null },
  "human:dylan",
  "2026-12-15",
  true,
);
assert(
  aiProposedProv.aiBadge !== null &&
    aiProposedProv.aiBadge.verified === false &&
    aiProposedProv.aiBadge.label.includes("ai:gemini-4-neon") &&
    aiProposedProv.aiBadge.label.includes("proposed"),
  "AI-proposed note must render explicit proposed badge",
);

const aiVerifiedProv = formatNoteProvenance(
  {
    by: "ai:claude-sonnet-4",
    actorKind: "ai",
    date: null,
    status: "verified",
    verifiedBy: "human:dylan",
    verifiedDate: "2026-12-15",
  },
  "human:dylan",
  "2026-12-15",
  true,
);
assert(
  aiVerifiedProv.aiBadge !== null &&
    aiVerifiedProv.aiBadge.verified === true &&
    aiVerifiedProv.aiBadge.label.includes("ai:claude-sonnet-4") &&
    aiVerifiedProv.aiBadge.label.includes("verified dylan"),
  "Verified AI note preserves original ai:* attribution plus verifier name without human: prefix",
);

// 6. Note block & inline token parsing
const parsedBlocks = parseNoteBlocks(rom81Note.text);
assert(parsedBlocks.length === 2 && parsedBlocks.every((b) => b.kind === "bullet"), "ROM.8.1-2 note parses into 2 outline bullets");
const inlineToks = tokenizeNoteInline('"No condemnation" (G2631 katakrima) answers [[ROM.5.16]].');
assert(inlineToks.some((t) => t.kind === "strongs" && t.text === "G2631"), "Inline tokenizer extracts G2631 Strong's code");
assert(inlineToks.some((t) => t.kind === "ref" && t.text === "Romans 5:16"), "Inline tokenizer expands [[ROM.5.16]] to human label");

// 7. Single-note layout across all 5 shapes
for (const shape of ["fit", "portrait", "square", "story", "slide"] as const) {
  const opts: EngraveOptions = { ...DEFAULT_ENGRAVE_OPTIONS, shape };
  const deck = layoutEngravedDeck(singleData, opts, fallbackTextMeasurer);
  assert(deck.slides.length === 1, `Single note should fit on 1 slide for shape=${shape}, got ${deck.slides.length}`);
  const sl = deck.slides[0];
  assert(sl.elements.some((e) => e.kind === "scripture"), `Single note (${shape}) includes scripture excerpt`);
  assert(sl.elements.some((e) => e.kind === "noteLines"), `Single note (${shape}) includes note lines`);
  assert(sl.footer.baselineY < sl.height, `Footer fits cleanly inside card bounds for ${shape}`);
}

// 8. Full-chapter extraction & AI filtering
const chapterDataDefault = buildEngraveSourceData({
  doc,
  marksByVerse,
  verseLookup: VERSE_BY_REF,
  translation: "BSB",
  mode: "chapter",
  targetNoteId: null,
  targetChapter: "ROM.8",
  includeAi: false,
});
assert(chapterDataDefault.chapterOverviewNotes.length === 1, "ROM.8 should have 1 chapter overview note");
assert(chapterDataDefault.chapterVerseNotes.length === 2, "ROM.8 default excludes unverified AI note (2 human verse notes)");
assert(chapterDataDefault.hiddenAiCount === 1, "ROM.8 default tracks 1 hidden unverified AI note");

const chapterDataWithAi = buildEngraveSourceData({
  doc,
  marksByVerse,
  verseLookup: VERSE_BY_REF,
  translation: "BSB",
  mode: "chapter",
  targetNoteId: null,
  targetChapter: "ROM.8",
  includeAi: true,
});
assert(chapterDataWithAi.chapterVerseNotes.length === 3 && chapterDataWithAi.hiddenAiCount === 0, "includeAi=true reveals the AI note in ROM.8");

// 9. Chapter Fit = 1 interleaved broadsheet; Chapter 4:5 = auto-paginated deck
const fitDeck = layoutEngravedDeck(
  chapterDataWithAi,
  { ...DEFAULT_ENGRAVE_OPTIONS, shape: "fit" },
  fallbackTextMeasurer,
);
assert(fitDeck.slides.length === 1, "Chapter notes in Fit mode must produce 1 continuous study sheet");
assert(fitDeck.noteCount === 4, `Expected 4 notes in ROM.8 with AI included, got ${fitDeck.noteCount}`);
assert(fitDeck.slides[0].height > 750, "Full chapter Fit sheet should grow vertically beyond a single portrait card");

const portraitDeck = layoutEngravedDeck(
  chapterDataWithAi,
  { ...DEFAULT_ENGRAVE_OPTIONS, shape: "portrait" },
  fallbackTextMeasurer,
);
assert(portraitDeck.slides.length >= 2, `Chapter notes in 4:5 mode should paginate into a multi-card deck, got ${portraitDeck.slides.length}`);
assert(portraitDeck.slides[0].isCover === true, "Chapter with overview note produces an editorial Cover slide first");
assert(
  portraitDeck.slides.every((s, idx) => s.footer.folioText === `${String(idx + 1).padStart(2, "0")} / ${String(portraitDeck.slides.length).padStart(2, "0")}`),
  "Every slide in a multi-card deck must have sequential tabular folios",
);

// 10. Stress pagination: 10 notes in one chapter on 1:1 square cards preserves every note cleanly
const heavyLines = [
  'title "Romans 8 Deep Dive"',
  "v11n eng",
  "by human:dylan",
  "date 2026-12-18",
  "",
];
for (let v = 1; v <= 10; v++) {
  heavyLines.push(`@ROM.8.${v}`);
  heavyLines.push(`  note "Reflection number ${v} examining life in the Spirit and freedom from sin in Romans 8 verse ${v}." #study`);
}
const heavyDoc = parseDocument(heavyLines.join("\n"));
const heavyData = buildEngraveSourceData({
  doc: heavyDoc,
  marksByVerse: new Map(),
  verseLookup: VERSE_BY_REF,
  translation: "BSB",
  mode: "chapter",
  targetNoteId: null,
  targetChapter: "ROM.8",
  includeAi: false,
});
const heavyDeck = layoutEngravedDeck(
  heavyData,
  { ...DEFAULT_ENGRAVE_OPTIONS, shape: "square", showScripture: false },
  fallbackTextMeasurer,
);
assert(heavyDeck.slides.length >= 3, `10 notes on 1:1 square should paginate across >= 3 slides, got ${heavyDeck.slides.length}`);
const emittedHeads = heavyDeck.slides.flatMap((s) => s.elements.filter((e) => e.kind === "noteHead"));
assert(emittedHeads.length === 10, `All 10 verse notes must be emitted across the deck, got ${emittedHeads.length}`);

// 11. Standalone .leaf slice validity & filename formatting
const noteLeaf = buildEngravedLeafSlice(singleData);
const noteLeafParsed = parseDocument(noteLeaf);
assert(
  noteLeafParsed.diagnostics.every((d) => d.severity !== "error") && noteLeaf.includes("@ROM.8.1-2"),
  "Single-note .leaf slice must parse cleanly with zero errors",
);
const chapLeaf = buildEngravedLeafSlice(chapterDataWithAi);
const chapLeafParsed = parseDocument(chapLeaf);
assert(
  chapLeafParsed.diagnostics.every((d) => d.severity !== "error") && chapLeaf.includes("@ROM.8.28-30"),
  "Chapter-notes .leaf slice must parse cleanly with zero errors",
);
assert(
  buildEngraveFileBase(singleData, DEFAULT_ENGRAVE_OPTIONS) === "interleaf-rom-8-1-2-vermilion-portrait",
  "Deterministic filename slug for single note (default Vermilion)",
);

// 12. Standalone passage mode & zero-notes fallback (share a verse/passage cleanly!)
const blankDoc = parseDocument("v11n eng\nby human:dylan\n");
const passageData = buildEngraveSourceData({
  doc: blankDoc,
  marksByVerse: new Map(),
  verseLookup: VERSE_BY_REF,
  translation: "BSB",
  mode: "passage",
  targetNoteId: null,
  targetChapter: "ROM.8",
  targetPassageRef: "ROM.8.1-2",
  includeAi: false,
});
assert(
  passageData.selectedPassage !== null &&
    passageData.selectedPassage.ref === "ROM.8.1-2" &&
    passageData.selectedPassage.verses.length === 2,
  "Passage mode extracts requested verse range from hydrated corpus",
);
for (const shape of ["fit", "portrait", "square", "story", "slide"] as const) {
  const deck = layoutEngravedDeck(
    passageData,
    { ...DEFAULT_ENGRAVE_OPTIONS, shape },
    fallbackTextMeasurer,
  );
  assert(deck.slides.length === 1, `Passage card renders on 1 slide for shape=${shape}`);
  const sl = deck.slides[0];
  assert(
    sl.elements.some((e) => e.kind === "noteLines") && sl.elements.some((e) => e.kind === "title"),
    `Passage card (${shape}) renders verse body and bold Scripture citation`,
  );
}
assert(
  buildEngraveFileBase(passageData, DEFAULT_ENGRAVE_OPTIONS) === "interleaf-rom-8-1-2-vermilion-portrait",
  "Deterministic filename slug for standalone passage",
);
const passageLeaf = buildEngravedLeafSlice(passageData);
const passageLeafParsed = parseDocument(passageLeaf);
assert(
  passageLeafParsed.diagnostics.every((d) => d.severity !== "error") && passageLeaf.includes("@ROM.8.1-2"),
  "Standalone passage .leaf metadata slice parses cleanly with zero errors",
);

// 13. PNG iTXt .leaf metadata round-trip (lossless self-carrying engraved PNG!)
// Valid 1×1 transparent PNG (67 bytes)
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);
assert(extractLeafFromPng(TINY_PNG) === null, "Plain PNG without Interleaf chunk returns null");
assert(extractLeafFromPng(new Uint8Array([1, 2, 3, 4])) === null, "Non-PNG bytes return null safely");

const embeddedPng = embedLeafInPng(TINY_PNG, noteLeaf);
assert(embeddedPng.length > TINY_PNG.length, "embedLeafInPng appends iTXt chunk cleanly");
const extractedNoteLeaf = extractLeafFromPng(embeddedPng);
assert(extractedNoteLeaf === noteLeaf, "extractLeafFromPng recovers exact UTF-8 .leaf source byte-for-byte");

// Idempotency: re-embedding replaces existing Interleaf iTXt chunk without duplicating it
const reEmbeddedPng = embedLeafInPng(embeddedPng, chapLeaf);
assert(
  extractLeafFromPng(reEmbeddedPng) === chapLeaf && reEmbeddedPng.length < embeddedPng.length + chapLeaf.length,
  "embedLeafInPng replaces existing Interleaf iTXt chunk idempotently",
);

// Non-ASCII Greek/Hebrew/Unicode round-trip
const unicodeLeaf = 'title "G2631 κατάκριμα · H4428 מֶלֶךְ"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note "No condemnation — κατάκριμα."\n';
assert(
  extractLeafFromPng(embedLeafInPng(TINY_PNG, unicodeLeaf)) === unicodeLeaf,
  "PNG iTXt round-trip preserves UTF-8 Greek & Hebrew cleanly",
);

// 14. PDF EmbeddedFiles + /AF .leaf container round-trip (single-source Rust WASM!)
const TINY_PDF = encoder.encode(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n",
);
const plainPdfExtract = extractLeafFromContainer(TINY_PDF);
assert(
  plainPdfExtract.ok && plainPdfExtract.format === "pdf" && plainPdfExtract.leaf === null,
  "Plain PDF without .leaf attachment detects pdf format with leaf=null",
);
const stampedPdf = embedLeafInContainer(TINY_PDF, unicodeLeaf, "romans-8.leaf");
assert(
  stampedPdf.ok && stampedPdf.format === "pdf" && stampedPdf.bytes !== null && stampedPdf.bytes.length > TINY_PDF.length,
  "embedLeafInContainer appends PDF EmbeddedFile cleanly",
);
const extractedPdf = extractLeafFromContainer(stampedPdf.bytes!);
assert(
  extractedPdf.ok &&
    extractedPdf.format === "pdf" &&
    extractedPdf.leaf === unicodeLeaf &&
    extractedPdf.filename === "romans-8.leaf",
  "extractLeafFromContainer recovers exact UTF-8 Greek/Hebrew .leaf and filename from stamped PDF",
);
const reStampedPdf = embedLeafInContainer(stampedPdf.bytes!, chapLeaf, "romans-8-v2.leaf");
assert(reStampedPdf.ok && reStampedPdf.bytes !== null, "Re-stamping a PDF succeeds cleanly");
const extractedPdf2 = extractLeafFromContainer(reStampedPdf.bytes!);
assert(
  extractedPdf2.ok && extractedPdf2.leaf === chapLeaf && extractedPdf2.filename === "romans-8-v2.leaf",
  "Re-stamping a PDF recovers the latest .leaf revision cleanly",
);

// 15. Scripture Label zero-import WASM + Rust QL subset slicing
const labelWasmInfo = await initScriptureLabelWasm();
assert(
  labelWasmInfo.importCount === 0 && labelWasmInfo.wasmBytes > 100_000,
  `Scripture Label WASM must have 0 imports and valid size (got imports=${labelWasmInfo.importCount}, bytes=${labelWasmInfo.wasmBytes})`,
);

const secretNoteText = "PRIVATE_UNSHARED_NOTE_MARKER_9911";
const qlTestLeaf = `title "Pauline & Psalms Study"
v11n eng
by human:dylan
date 2026-12-18

@PSA.51.1
  mark blue #mercy [date 2025-05-01]
  note "${secretNoteText} — mercy in Psalm 51" #mercy [date 2025-05-01]
  read 2025-05-01

@ROM.8.1
  mark gold #grace [date 2026-12-15]
  note "Forensic acquittal in Christ — no condemnation ]]> safe CDATA" #grace [date 2026-12-15]
  read 2026-12-15

@JHN.3.16
  note "God so loved the world" #love [date 2026-12-18, by ai:claude-sonnet-4]
`;

// Full label across all 3 themes, privacy default OFF, zero legacy engine wording
for (const theme of SCRIPTURE_LABEL_THEMES) {
  const svgRes = engraveScriptureLabelSvg({
    source: qlTestLeaf,
    titleOverride: "",
    scopeLabel: "",
    theme,
    embed: false,
  });
  assert(
    svgRes.svg.includes("<svg ") &&
      svgRes.svg.trimEnd().endsWith("</svg>") &&
      svgRes.width === 500 &&
      svgRes.height > 400 &&
      svgRes.svg.includes(SCRIPTURE_LABEL_TITLE) &&
      svgRes.svg.includes("INTERLEAF · .LEAF") &&
      svgRes.svg.includes("ENG V11N") &&
      !svgRes.svg.includes('<metadata id="interleaf-leaf"') &&
      !svgRes.svg.includes(secretNoteText) &&
      !/blood/i.test(svgRes.svg),
    `Scripture Label SVG (${theme}, embed=false) failed privacy/branding assertions`,
  );
}

const fullJson = engraveScriptureLabelJson({
  source: qlTestLeaf,
  titleOverride: "",
  scopeLabel: "",
}).facts;
assert(
  fullJson.schema === "interleaf.scripture-label.v1" &&
    fullJson.canon.scope === "protestant" &&
    fullJson.canon.total_chapters === 1189 &&
    fullJson.coverage.chapters_studied === 3 &&
    fullJson.scope === null &&
    !/blood/i.test(JSON.stringify(fullJson)),
  `Full Scripture Label JSON unexpected: ${JSON.stringify(fullJson)}`,
);

// Deuterocanon auto-expansion (1,406 chapters)
const dcLeaf = `${qlTestLeaf}\n@WIS.7.26\n  note "Radiance of eternal light" #wisdom\n`;
const dcJson = engraveScriptureLabelJson({
  source: dcLeaf,
  titleOverride: "",
  scopeLabel: "",
}).facts;
assert(
  dcJson.canon.scope === "ecumenical" &&
    dcJson.canon.includes_deuterocanon &&
    dcJson.canon.total_chapters === 1406,
  `Expected ecumenical 1,406-chapter canon for DC study, got ${JSON.stringify(dcJson.canon)}`,
);

// QL subset slicing: #grace excludes Psalm 51 private note even when embed=true!
const graceSlice = sliceLeafForScriptureLabel(qlTestLeaf, "#grace", "BSB", demoStudyProvider);
assert(
  graceSlice.ok &&
    graceSlice.scopeLabel === "#grace" &&
    graceSlice.matchedArtifacts === 2 &&
    graceSlice.slicedLeaf.includes("@ROM.8.1") &&
    !graceSlice.slicedLeaf.includes(secretNoteText) &&
    !graceSlice.slicedLeaf.includes("@PSA.51.1"),
  `#grace QL slice should contain only ROM.8.1 artifacts and exclude Psalm 51 (got ${JSON.stringify(graceSlice)})`,
);

const graceSvgEmbed = engraveScriptureLabelSvg({
  source: graceSlice.slicedLeaf,
  titleOverride: "",
  scopeLabel: graceSlice.scopeLabel,
  theme: "paper",
  embed: true,
});
assert(
  graceSvgEmbed.svg.includes(">QL</tspan>") &&
    graceSvgEmbed.svg.includes(">· #grace</tspan>") &&
    graceSvgEmbed.svg.includes('<metadata id="interleaf-leaf"') &&
    graceSvgEmbed.svg.includes("INTERLEAF · .LEAF · EMBEDDED") &&
    graceSvgEmbed.svg.includes("]]]]><![CDATA[>") &&
    !graceSvgEmbed.svg.includes(secretNoteText),
  "QL-sliced SVG with embed=true must render QL scope, split ]]> safely, and NEVER leak excluded private notes",
);

const graceJson = engraveScriptureLabelJson({
  source: graceSlice.slicedLeaf,
  titleOverride: "",
  scopeLabel: graceSlice.scopeLabel,
}).facts;
assert(
  graceJson.scope === "#grace" &&
    graceJson.coverage.chapters_studied === 1 &&
    graceJson.artifacts.total === 2,
  `QL-sliced JSON counts must reflect only #grace subset (got ${JSON.stringify(graceJson)})`,
);

// PNG iTXt with QL-sliced embed=true carries ONLY the sliced subset
const slicedPng = embedLeafInPng(TINY_PNG, graceSlice.slicedLeaf);
const extractedSlicedPng = extractLeafFromPng(slicedPng);
assert(
  extractedSlicedPng !== null &&
    extractedSlicedPng.includes("@ROM.8.1") &&
    !extractedSlicedPng.includes(secretNoteText),
  "PNG iTXt embedded with QL-sliced leaf must never leak excluded private notes",
);

// QL scope query (`ref in OT`) & date query (`date >= 2026-01-01`)
const otSlice = sliceLeafForScriptureLabel(qlTestLeaf, "ref in OT", "BSB", demoStudyProvider);
assert(
  otSlice.ok &&
    otSlice.slicedLeaf.includes("@PSA.51.1") &&
    !otSlice.slicedLeaf.includes("@ROM.8.1") &&
    !otSlice.slicedLeaf.includes("@JHN.3.16"),
  "ref in OT QL slice must include only OT annotations",
);

const recentSlice = sliceLeafForScriptureLabel(qlTestLeaf, "date >= 2026-01-01", "BSB", demoStudyProvider);
assert(
  recentSlice.ok &&
    recentSlice.slicedLeaf.includes("@ROM.8.1") &&
    !recentSlice.slicedLeaf.includes("@PSA.51.1"),
  "date >= 2026-01-01 QL slice must filter out 2025 entries",
);

// Corpus-backed Strong's QL query (`G2631` appears in ROM.8.1 in hydrated BSB corpus)
const strongsSlice = sliceLeafForScriptureLabel(
  qlTestLeaf,
  "verses where strongs = G2631",
  "BSB",
  demoStudyProvider,
);
assert(
  strongsSlice.ok &&
    strongsSlice.slicedLeaf.includes("@ROM.8.1") &&
    !strongsSlice.slicedLeaf.includes("@PSA.51.1") &&
    !strongsSlice.slicedLeaf.includes(secretNoteText),
  "Corpus-backed Strong's QL slice (G2631) must include ROM.8.1 and exclude Psalm 51",
);

// Valid 0-match QL succeeds cleanly with 0 artifacts
const zeroSlice = sliceLeafForScriptureLabel(
  qlTestLeaf,
  "artifacts where tag = #nonexistent_tag_xyz",
  "BSB",
  demoStudyProvider,
);
assert(
  zeroSlice.ok && zeroSlice.matchedArtifacts === 0,
  "Valid 0-match QL query must succeed cleanly with 0 artifacts",
);
const zeroJson = engraveScriptureLabelJson({
  source: zeroSlice.slicedLeaf,
  titleOverride: "",
  scopeLabel: zeroSlice.scopeLabel,
}).facts;
assert(
  zeroJson.artifacts.total === 0 && zeroJson.coverage.chapters_studied === 0,
  "0-match QL Scripture Label must report 0 artifacts and 0 studied chapters",
);

// Invalid QL syntax returns structured validation error
const badQl = sliceLeafForScriptureLabel(
  qlTestLeaf,
  "artifacts where ??? invalid",
  "BSB",
  demoStudyProvider,
);
assert(
  !badQl.ok && typeof badQl.error === "string" && badQl.error.length > 0,
  "Invalid QL syntax must return ok=false with structured validation error",
);

console.log(`ALL NOTE ENGRAVER CHECKS PASSED (${assertions} assertions).`);
