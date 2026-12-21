import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { compileAndVerifyCapture } from "../src/core/compiler.js";
import {
  classifySupportedFile,
  deriveFileTitle,
  extractTransferFiles,
  partitionInputFiles,
  shouldTreatPasteAsFile,
  type FileLike,
} from "../src/core/file-input.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import {
  applyLeafMutationPreservingHeader,
  buildLeafHeaderBlock,
  formatShareTextFromParsed,
  hasLeadingLeafHeader,
  stripLeadingLeafHeader,
  toggleLeafHeader,
  validateEditableLeaf,
} from "../src/core/leaf-edit.js";
import { buildDeterministicFallbackPlan, createVerbatimSpans } from "../src/core/verbatim.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);

describe("Header toggle & live editable .leaf helpers", () => {
  test("toggles standalone .leaf header off/on while preserving manual edits", async () => {
    const spans = await createVerbatimSpans(
      ["Highview - Luke 24", "12/20/2026", "- Peter's shame -> Faith at the tomb"],
      "supernote_ink",
      engine,
    );
    const compiled = await compileAndVerifyCapture(
      spans,
      buildDeterministicFallbackPlan(spans, engine, null),
      engine,
      { mode: "pending", dateIso: "2026-12-21", humanActor: "human:dylan", title: "HV 12-20", tag: "#capture" },
    );

    // Default fragment has NO header and matches stripped leafDocument byte-for-byte
    expect(hasLeadingLeafHeader(compiled.leafFragment)).toBe(false);
    expect(hasLeadingLeafHeader(compiled.leafDocument)).toBe(true);
    expect(stripLeadingLeafHeader(compiled.leafDocument)).toBe(compiled.leafFragment);

    // User manually edits fragment, then toggles Header ON and back OFF — edits survive 100%
    const editedFragment = compiled.leafFragment.replace("#capture", "#sermon");
    const headerBlock = buildLeafHeaderBlock({
      title: "HV 12-20",
      actor: "human:dylan",
      dateIso: compiled.dateIso,
    });
    const withHeader = toggleLeafHeader(editedFragment, true, headerBlock);
    expect(withHeader).toContain('title "HV 12-20"');
    expect(withHeader).toContain("date 2026-12-20");
    expect(withHeader).toContain("#sermon");

    // Turning header back OFF returns the exact edited fragment
    const strippedAgain = toggleLeafHeader(withHeader, false, headerBlock);
    expect(strippedAgain).toBe(editedFragment);
  });

  test("validates edited headerless fragments and reports accurate 1-indexed error lines", () => {
    const validFrag = "@LUK.24.12\n  note: #sermon [by human:dylan, date 2026-12-20]\n    Peter ran to the tomb.\n";
    const ok = validateEditableLeaf(validFrag, engine, "human:dylan");
    expect(ok.hasHeader).toBe(false);
    expect(ok.errors).toEqual([]);
    expect(ok.parsed.artifacts).toHaveLength(1);
    expect(ok.parsed.artifacts[0].line).toBe(2);
    expect(ok.fragmentForVault).toBe(validFrag.trim());
    expect(formatShareTextFromParsed(ok.parsed, engine)).toContain("Luke 24:12");
    expect(formatShareTextFromParsed(ok.parsed, engine)).toContain("Peter ran to the tomb.");

    // Out-of-bounds verse error (E004) reports line 1 of the fragment (not line 4 of the probe wrapper!)
    const badFrag = "@ROM.8.99\n  note:\n    Invalid verse\n";
    const bad = validateEditableLeaf(badFrag, engine, "human:dylan");
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.errors[0].code).toBe("E004");
    expect(bad.errors[0].line).toBe(1);

    // Vault fragment strips leading header when user had Header ON
    const withHeader = `title "HV 12-20"\nv11n eng\nby human:dylan\ndate 2026-12-20\n\n${validFrag}`;
    const hdrVal = validateEditableLeaf(withHeader, engine, "human:dylan");
    expect(hdrVal.hasHeader).toBe(true);
    expect(hdrVal.errors).toEqual([]);
    expect(hdrVal.fragmentForVault).toBe(validFrag.trim());
  });

  test("applies Rust core updateNoteLines and deleteLines cleanly to headerless fragments", () => {
    const frag =
      "@LUK.24.12\n  note: #capture [by human:dylan, date 2026-12-20]\n    Peter's shame -> Faith at the tomb\n  xref -> JHN.20.3 [by human:dylan, date 2026-12-20]\n";
    const val = validateEditableLeaf(frag, engine, "human:dylan");
    const note = val.parsed.artifacts.find((a) => a.kind === "note")!;
    const updated = applyLeafMutationPreservingHeader(frag, "human:dylan", (probe, off) =>
      engine.applyMutation({
        op: "updateNoteLines",
        source: probe,
        startLine: note.line + off,
        endLine: note.endLine + off,
        nextText: "Peter ran from shame to faith at the tomb.",
      }),
    );
    expect(hasLeadingLeafHeader(updated)).toBe(false);
    expect(updated).toContain("Peter ran from shame to faith at the tomb.");
    expect(updated).toContain("xref -> JHN.20.3");

    const val2 = validateEditableLeaf(updated, engine, "human:dylan");
    const xref = val2.parsed.artifacts.find((a) => a.kind === "xref")!;
    const deleted = applyLeafMutationPreservingHeader(updated, "human:dylan", (probe, off) =>
      engine.applyMutation({
        op: "deleteLines",
        source: probe,
        startLine: xref.line + off,
        endLine: xref.endLine + off,
      }),
    );
    expect(deleted).not.toContain("JHN.20.3");
    expect(deleted).toContain("Peter ran from shame to faith at the tomb.");
  });
});

describe("First-class file paste, drag-drop, and classification", () => {
  test("classifies all supported extensions and clipboard MIME types while rejecting unsupported binaries", () => {
    expect(classifySupportedFile({ name: "HV 12-20.note", type: "" })).toBe("supernote");
    expect(classifySupportedFile({ name: "margin.mark", type: "application/octet-stream" })).toBe("supernote");
    expect(classifySupportedFile({ name: "sermon.rmdoc", type: "application/zip" })).toBe("remarkable_rmdoc");
    expect(classifySupportedFile({ name: "HV 12-20.png", type: "image/png" })).toBe("image");
    expect(classifySupportedFile({ name: "", type: "image/png" })).toBe("image");
    expect(classifySupportedFile({ name: "blob", type: "image/jpeg" })).toBe("image");
    expect(classifySupportedFile({ name: "notes.md", type: "" })).toBe("text");
    expect(classifySupportedFile({ name: "notes.txt", type: "text/plain" })).toBe("text");
    expect(classifySupportedFile({ name: "doc.pdf", type: "application/pdf" })).toBeNull();
    expect(classifySupportedFile({ name: "icon.svg", type: "image/svg+xml" })).toBeNull();
    expect(classifySupportedFile({ name: "archive.zip", type: "application/zip" })).toBeNull();
  });

  test("derives clean titles and handles generic screenshot names", () => {
    expect(deriveFileTitle({ name: "HV 12-20.png", type: "image/png" })).toBe("HV 12-20");
    expect(deriveFileTitle({ name: "Luke 24.note", type: "" })).toBe("Luke 24");
    expect(deriveFileTitle({ name: "image.png", type: "image/png" }, "Pasted Note")).toBe("Pasted Note");
    expect(deriveFileTitle({ name: "", type: "image/png" }, "Pasted Note")).toBe("Pasted Note");
  });

  test("deduplicates clipboardData.items + files and batches multi-page pasted images in natural order", () => {
    const p2: FileLike = { name: "page-2.png", type: "image/png", size: 200, lastModified: 2 };
    const p1: FileLike = { name: "page-1.png", type: "image/png", size: 100, lastModified: 1 };
    const p10: FileLike = { name: "page-10.png", type: "image/png", size: 300, lastModified: 3 };

    const extracted = extractTransferFiles({
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => p2 },
        { kind: "file", type: "image/png", getAsFile: () => p1 },
      ],
      files: [p2, p1, p10],
    });
    expect(extracted).toHaveLength(3);

    const part = partitionInputFiles(extracted);
    expect(part.kind).toBe("image_batch");
    if (part.kind === "image_batch") {
      expect(part.files.map((f) => f.name)).toEqual(["page-1.png", "page-2.png", "page-10.png"]);
    }

    const unsup = partitionInputFiles([{ name: "sermon.pdf", type: "application/pdf", size: 500 }]);
    expect(unsup).toEqual({ kind: "unsupported", names: ["sermon.pdf"] });
  });

  test("distinguishes real file/screenshot pastes from Word/Excel rich-text bitmap previews", () => {
    // 1. Screenshot paste (empty plainText) inside textarea -> file paste!
    expect(shouldTreatPasteAsFile([{ name: "image.png", type: "image/png" }], "", true)).toBe(true);
    // 2. Finder copy of HV 12-20.png inside textarea (macOS puts filename in text/plain) -> file paste!
    expect(shouldTreatPasteAsFile([{ name: "HV 12-20.png", type: "image/png" }], "HV 12-20.png", true)).toBe(true);
    // 3. Finder copy of Luke 24.note inside textarea -> file paste!
    expect(shouldTreatPasteAsFile([{ name: "Luke 24.note", type: "" }], "Luke 24.note", true)).toBe(true);
    // 4. Finder copy of sermon.md inside textarea -> file paste!
    expect(shouldTreatPasteAsFile([{ name: "sermon.md", type: "text/markdown" }], "sermon.md", true)).toBe(true);
    // 5. Copy Image from webpage -> file paste!
    expect(
      shouldTreatPasteAsFile([{ name: "image.png", type: "image/png" }], "https://example.com/note.png", true),
    ).toBe(true);
    // 6. Copy rich prose from Word/Excel inside textarea (attaches generic image.png preview) -> keep text paste!
    expect(
      shouldTreatPasteAsFile(
        [{ name: "image.png", type: "image/png" }],
        "Romans 8:1\nThere is now no condemnation in Christ Jesus.",
        true,
      ),
    ).toBe(false);
    // 7. Pasting anywhere outside a text input -> always treat clipboard file as file paste!
    expect(shouldTreatPasteAsFile([{ name: "image.png", type: "image/png" }], "some text", false)).toBe(true);
  });
});
