import { describe, expect, test } from "bun:test";
import {
  decodeCtcGreedy,
  extractDbNetBoxes,
  parsePaddleCharDict,
  reconstructOcrLayout,
  type OcrTextBox,
} from "../src/core/offline-ocr.js";

describe("Capture browser offline OCR primitives (PP-OCRv6 / zero-OpenCV)", () => {
  test("parses PaddleOCR inference.yml character_dict cleanly with blank + space tokens", () => {
    const sampleYaml = `Global:
  model_name: PP-OCRv6_small_rec
PostProcess:
  name: CTCLabelDecode
  character_dict:
  - '0'
  - '1'
  - A
  - ''''
  - ":"
  - "-"
  use_space_char: true
`;
    const chars = parsePaddleCharDict(sampleYaml);
    expect(chars).toEqual(["", "0", "1", "A", "'", ":", "-", " "]);
  });

  test("decodes CTC greedy logits collapsing repeats and blanks", () => {
    // chars: ["", "L", "U", "K", " "]
    const chars = ["", "L", "U", "K", " "];
    // Timesteps: blank(0), L(1), L(1), blank(0), U(2), K(3), K(3)
    const seq = [0, 1, 1, 0, 2, 3, 3];
    const V = chars.length;
    const logits = new Float32Array(seq.length * V);
    for (let t = 0; t < seq.length; t++) {
      logits[t * V + seq[t]] = 0.95;
    }
    const decoded = decodeCtcGreedy(logits, seq.length, V, chars);
    expect(decoded.text).toBe("LUK");
    expect(decoded.confidence).toBeCloseTo(0.95, 2);
  });

  test("extracts connected-component bounding boxes from DBNet probability maps with unclip expansion", () => {
    const w = 64;
    const h = 32;
    const prob = new Float32Array(w * h);
    // Draw a 20x6 high-probability text strip at x=10..29, y=12..17
    for (let y = 12; y < 18; y++) {
      for (let x = 10; x < 30; x++) {
        prob[y * w + x] = 0.85;
      }
    }
    const boxes = extractDbNetBoxes(prob, w, h, { thresh: 0.2, boxThresh: 0.4, unclipRatio: 1.5 });
    expect(boxes).toHaveLength(1);
    expect(boxes[0].x0).toBeLessThan(10);
    expect(boxes[0].x1).toBeGreaterThan(30);
    expect(boxes[0].y0).toBeLessThan(12);
    expect(boxes[0].y1).toBeGreaterThan(18);
    expect(boxes[0].score).toBeGreaterThan(0.8);
  });

  test("reconstructs Luke 24 handwritten layout: splits corner date, joins same-row words, merges wrapped bullet paragraphs", () => {
    const boxes: OcrTextBox[] = [
      { text: "Highview - Luke 24", x0: 44, y0: 49, x1: 630, y1: 120, confidence: 0.95 },
      { text: "12/20/2026", x0: 1046, y0: 58, x1: 1360, y1: 122, confidence: 0.94 },
      { text: "-Peter's shame → Faith at the tomb", x0: 9, y0: 227, x1: 1020, y1: 295, confidence: 0.93 },
      { text: "Remember", x0: 46, y0: 382, x1: 300, y1: 445, confidence: 0.97 },
      { text: "Understand Experience", x0: 453, y0: 365, x1: 1120, y1: 432, confidence: 0.94 },
      { text: "He shut their eyes to get to their hearts", x0: 39, y0: 575, x1: 1180, y1: 645, confidence: 0.95 },
      { text: "-The Lord is the initiator and stirrer of hearts.", x0: 10, y0: 767, x1: 1240, y1: 830, confidence: 0.94 },
      { text: "All understanding is a gift from God", x0: 55, y0: 855, x1: 1020, y1: 918, confidence: 0.94 },
      { text: "-We grow angry in our impatience. Our eyes", x0: 10, y0: 1302, x1: 1210, y1: 1365, confidence: 0.92 },
      { text: "easily get fixed on things of this Earth.He will", x0: 64, y0: 1390, x1: 1260, y1: 1452, confidence: 0.93 },
      { text: "change hearts and restore what is broken.", x0: 67, y0: 1478, x1: 1190, y1: 1540, confidence: 0.95 },
    ];

    const out = reconstructOcrLayout(boxes, 1404);
    expect(out.lines[0]).toBe("Highview - Luke 24");
    expect(out.lines[1]).toBe("12/20/2026");
    expect(out.lines[2]).toBe("- Peter's shame → Faith at the tomb");
    expect(out.lines[3]).toBe("Remember Understand Experience");
    expect(out.lines[4]).toBe("He shut their eyes to get to their hearts");
    expect(out.lines[5]).toBe("- The Lord is the initiator and stirrer of hearts. All understanding is a gift from God");
    expect(out.lines[6]).toBe(
      "- We grow angry in our impatience. Our eyes easily get fixed on things of this Earth. He will change hearts and restore what is broken.",
    );
  });
});
