import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import { interleafReaderUrl, tokenizeLeafScript, tokenReaderHref } from "../src/ui/leaf-highlight.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);

describe("Interleaf .leaf syntax highlighter", () => {
  test("highlights headers, anchors, xrefs, metadata brackets, tags, actors, and dates", () => {
    const doc = [
      'title "Study Capture"',
      "v11n eng",
      "by human:dylan",
      "date 2026-12-20",
      "",
      "@1SA.14.6",
      "  xref -> JHN.3.18 [rel parallel, by ai:cf-gemma-4-26b, verified human:dylan 2026-12-20]",
      "  note: #capture [by human:dylan, date 2026-12-20]",
      '    Jonathan literally says, "Nothing can hinder the Lord from saving by many or by few." See [[ROM.8.1]] and @JHN.3.18',
    ].join("\n");

    const lines = tokenizeLeafScript(doc, engine);
    expect(lines[0]).toContainEqual({ kind: "header-kw", text: "title" });
    expect(lines[0]).toContainEqual({ kind: "string", text: '"Study Capture"' });
    expect(lines[2]).toContainEqual({ kind: "blame-human", text: "human:dylan" });
    expect(lines[3]).toContainEqual({ kind: "date", text: "2026-12-20" });
    expect(lines[5]).toEqual([{ kind: "anchor", text: "@1SA.14.6" }]);

    // xref line tokens
    expect(lines[6]).toContainEqual({ kind: "kw", text: "xref" });
    expect(lines[6]).toContainEqual({ kind: "op", text: "->" });
    expect(lines[6]).toContainEqual({ kind: "ref", text: "JHN.3.18" });
    expect(lines[6]).toContainEqual({ kind: "blame-ai", text: "ai:cf-gemma-4-26b" });
    expect(lines[6]).toContainEqual({ kind: "blame-human", text: "verified" });
    expect(lines[6]).toContainEqual({ kind: "blame-human", text: "human:dylan" });

    // note header line tokens
    expect(lines[7]).toContainEqual({ kind: "kw", text: "note:" });
    expect(lines[7]).toContainEqual({ kind: "tag", text: "#capture" });

    // note prose line: English words and quotes stay plain; [[ROM.8.1]] and @JHN.3.18 highlight cleanly
    expect(lines[8].some((t) => t.kind === "string")).toBe(false);
    expect(lines[8].some((t) => t.kind === "op")).toBe(false);
    expect(lines[8]).toContainEqual({ kind: "ref", text: "ROM.8.1" });
    expect(lines[8]).toContainEqual({ kind: "anchor", text: "@JHN.3.18" });
  });

  test("builds Interleaf Reader deep links for anchors and refs (not non-ref tokens)", () => {
    expect(interleafReaderUrl("1SA.14.6")).toBe("https://interleaf.bible/?ref=1SA.14.6");
    expect(interleafReaderUrl("@1SA.13-14")).toBe("https://interleaf.bible/?ref=1SA.13-14");
    expect(tokenReaderHref({ kind: "anchor", text: "@1SA.14.52" }, engine)).toBe(
      "https://interleaf.bible/?ref=1SA.14.52",
    );
    expect(tokenReaderHref({ kind: "ref", text: "JHN.3.18" }, engine)).toBe(
      "https://interleaf.bible/?ref=JHN.3.18",
    );
    expect(tokenReaderHref({ kind: "ref", text: "BSB" }, engine)).toBeNull();
    expect(tokenReaderHref({ kind: "kw", text: "note:" }, engine)).toBeNull();
  });
});
