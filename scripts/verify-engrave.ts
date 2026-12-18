import { parseDocument, type MarkArtifact } from "../src/core/parser";
import { expandRefToVerses } from "../src/core/bible";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { PRESETS } from "../src/core/presets";
import { VERSE_BY_REF } from "../src/demo-provider";
import {
  buildEngravedLeafSlice,
  buildEngraveFileBase,
  buildEngraveSourceData,
  countChangedAdvancedOptions,
  DEFAULT_ENGRAVE_OPTIONS,
  formatNoteProvenance,
  normalizeHex,
  prefersLightInk,
  resolveCardPalette,
  type EngraveOptions,
} from "../src/engrave/model";
import {
  fallbackTextMeasurer,
  layoutEngravedDeck,
  parseNoteBlocks,
  tokenizeNoteInline,
} from "../src/engrave/layout";
import { buildStoreZip, crc32 } from "../src/engrave/zip";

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

// 2. Palette contrast & theme tokens
assert(DEFAULT_ENGRAVE_OPTIONS.theme === "vermilion", "Default Engraver theme must be Vermilion");
assert(resolveCardPalette("paper", "#000000").bg === "#FAF8F1", "Paper theme uses DESIGN.md Fold White");
assert(resolveCardPalette("ink", "#000000").bg === "#1B1A18", "Ink theme uses DESIGN.md Matte Sumi Ink");
assert(resolveCardPalette("vermilion", "#000000").bg === "#C33D29", "Vermilion theme uses DESIGN.md Vermilion Kozo");
assert(prefersLightInk("#1d3557") === true, "Dark navy custom background uses light ink");
assert(prefersLightInk("#f4efe2") === false, "Warm light custom background uses dark ink");
assert(normalizeHex("#abc") === "#aabbcc", "normalizeHex expands 3-digit hex");
assert(normalizeHex("not-hex") === null, "normalizeHex rejects invalid strings");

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
  buildEngraveFileBase(singleData, DEFAULT_ENGRAVE_OPTIONS) === "interleaf-rom-8-1-2-vermilion-portrait-2x",
  "Deterministic filename slug for single note (default Vermilion)",
);
assert(
  countChangedAdvancedOptions({ ...DEFAULT_ENGRAVE_OPTIONS, font: "literata", scale: 3 }) === 2,
  "countChangedAdvancedOptions counts modified advanced settings accurately",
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
  buildEngraveFileBase(passageData, DEFAULT_ENGRAVE_OPTIONS) === "interleaf-rom-8-1-2-vermilion-portrait-2x",
  "Deterministic filename slug for standalone passage",
);

console.log(`ALL NOTE ENGRAVER CHECKS PASSED (${assertions} assertions).`);
