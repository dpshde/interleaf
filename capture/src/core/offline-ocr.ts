/**
 * Zero-OpenCV, lazy-loaded browser offline handwriting & print OCR for Interleaf Capture.
 *
 * Uses official Apache-2.0 PaddlePaddle ONNX models (`PP-OCRv6_tiny_det` 1.8 MB +
 * `PP-OCRv6_small_rec` 20.5 MB) via lazy `onnxruntime-web/wasm` (Vite content-hashed WASM).
 * Model weights are fetched on first offline OCR use and cached permanently in the
 * browser Cache API (`interleaf-capture-ocr-v1`), keeping initial page load at 0 KB.
 */

const OCR_CACHE_NAME = "interleaf-capture-ocr-v1";
const HF_BASE = "https://huggingface.co/PaddlePaddle";
const DET_MODEL_URL = `${HF_BASE}/PP-OCRv6_tiny_det_onnx/resolve/main/inference.onnx`;
const REC_MODEL_URL = `${HF_BASE}/PP-OCRv6_small_rec_onnx/resolve/main/inference.onnx`;
const REC_CONFIG_URL = `${HF_BASE}/PP-OCRv6_small_rec_onnx/resolve/main/inference.yml`;

const DET_MAX_SIDE = 960;
const DET_THRESH = 0.2;
const DET_BOX_THRESH = 0.4;
const DET_UNCLIP_RATIO = 1.5;
const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 3200;

export interface OfflineOcrPageInput {
  readonly page: number;
  readonly dataUrl: string;
}

export interface OfflineOcrResult {
  readonly text: string;
  readonly lines: readonly string[];
  readonly linePages: readonly number[];
}

export interface DbNetBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly score: number;
}

export interface OcrTextBox {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly confidence: number;
}

/**
 * Zero-dependency parser for PaddleOCR `inference.yml`'s `character_dict:` list.
 * Prepends CTC blank (`""`) at index 0 and appends `" "` (`use_space_char: true`).
 */
export function parsePaddleCharDict(yamlText: string): string[] {
  const dict: string[] = [];
  let inDict = false;
  let listIndent = -1;

  for (const rawLine of yamlText.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!inDict) {
      if (trimmed === "character_dict:") {
        inDict = true;
      }
      continue;
    }
    if (!trimmed) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (!trimmed.startsWith("-")) {
      if (listIndent === -1 || indent <= listIndent) break;
      continue;
    }
    if (listIndent === -1) listIndent = indent;
    if (indent < listIndent) break;

    const val = trimmed.slice(1).trim();
    if (!val) {
      dict.push(" ");
      continue;
    }
    if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      dict.push(val.slice(1, -1).replace(/''/g, "'"));
    } else if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      try {
        dict.push(JSON.parse(val) as string);
      } catch {
        dict.push(val.slice(1, -1));
      }
    } else {
      dict.push(val);
    }
  }

  return ["", ...dict, " "];
}

/**
 * Extract axis-aligned text-line bounding boxes from a DBNet probability map `[1, 1, H, W]`
 * using fast 4-connected component BFS and DBNet unclip expansion (zero OpenCV dependency).
 */
export function extractDbNetBoxes(
  prob: Float32Array,
  width: number,
  height: number,
  options: { thresh?: number; boxThresh?: number; unclipRatio?: number } = {},
): DbNetBox[] {
  const thresh = options.thresh ?? DET_THRESH;
  const boxThresh = options.boxThresh ?? DET_BOX_THRESH;
  const unclipRatio = options.unclipRatio ?? DET_UNCLIP_RATIO;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const boxes: DbNetBox[] = [];

  for (let i = 0; i < total; i++) {
    if (visited[i] || prob[i] < thresh) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let sum = 0;
    let count = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sum += prob[idx];
      count++;

      if (x > 0 && !visited[idx - 1] && prob[idx - 1] >= thresh) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < width && !visited[idx + 1] && prob[idx + 1] >= thresh) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && !visited[idx - width] && prob[idx - width] >= thresh) {
        visited[idx - width] = 1;
        queue[tail++] = idx - width;
      }
      if (y + 1 < height && !visited[idx + width] && prob[idx + width] >= thresh) {
        visited[idx + width] = 1;
        queue[tail++] = idx + width;
      }
    }

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 3 || bh < 3 || count < 12) continue;
    const score = sum / count;
    if (score < boxThresh) continue;

    const dist = (bw * bh * unclipRatio) / (2 * (bw + bh));
    boxes.push({
      x0: Math.max(0, minX - dist),
      y0: Math.max(0, minY - dist),
      x1: Math.min(width, maxX + 1 + dist),
      y1: Math.min(height, maxY + 1 + dist),
      score,
    });
  }

  return boxes;
}

/** Standard CTC greedy decoder (`[1, T, V]` -> string + mean peak probability). */
export function decodeCtcGreedy(
  logits: Float32Array,
  timesteps: number,
  vocabSize: number,
  chars: readonly string[],
): { text: string; confidence: number } {
  let prev = 0;
  let text = "";
  let confSum = 0;
  let confCount = 0;

  for (let t = 0; t < timesteps; t++) {
    const base = t * vocabSize;
    let bestIdx = 0;
    let bestVal = logits[base];
    for (let v = 1; v < vocabSize; v++) {
      const val = logits[base + v];
      if (val > bestVal) {
        bestVal = val;
        bestIdx = v;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      const ch = chars[bestIdx];
      if (ch !== undefined) text += ch;
      confSum += bestVal;
      confCount++;
    }
    prev = bestIdx;
  }

  return {
    text: text.trim(),
    confidence: confCount > 0 ? confSum / confCount : 0,
  };
}

const BULLET_START_RE = /^(?:[-*•–—]\s*\S|\d{1,2}[.)]\s+\S)/;
const STANDALONE_DATE_SHAPE_RE =
  /^(?:\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z.]*\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{2,4})?)$/i;

function normalizeOcrSpacing(text: string): string {
  // Normalize tight bullet prefix `-Word` -> `- Word` and tight punctuation `Earth.He` -> `Earth. He`
  // without touching URLs, decimal numbers, or USFM refs like `ROM.8.1`.
  return text
    .replace(/^[-–—](?=[A-Za-z])/, "- ")
    .replace(/([a-z])([.,;!?])([A-Z])/g, "$1$2 $3")
    .replace(/\s+/g, " ")
    .trim();
}

interface VisualRow {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  height: number;
}

/**
 * Reconstruct clean reading-order lines & wrapped bullet paragraphs from raw OCR bounding boxes:
 * - Merges boxes on the same visual row (while splitting far-right corner dates/metadata onto their own line).
 * - Joins tightly wrapped continuation lines into single coherent thoughts/bullets while keeping
 *   headings, corner dates, and distinct bullet items separated cleanly.
 */
export function reconstructOcrLayout(
  boxes: readonly OcrTextBox[],
  pageWidth: number,
): { text: string; lines: string[] } {
  const valid = boxes
    .map((b) => ({ ...b, text: normalizeOcrSpacing(b.text) }))
    .filter((b) => b.text.length > 0 && !(b.confidence < 0.25 && b.text.length < 3));

  if (valid.length === 0) return { text: "", lines: [] };

  // Group boxes into visual rows by vertical center proximity
  const sorted = [...valid].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const rawRowGroups: OcrTextBox[][] = [];

  for (const box of sorted) {
    const cy = (box.y0 + box.y1) / 2;
    const h = Math.max(8, box.y1 - box.y0);
    let placed = false;
    for (const grp of rawRowGroups) {
      const refY = grp.reduce((acc, g) => acc + (g.y0 + g.y1) / 2, 0) / grp.length;
      const refH = grp.reduce((acc, g) => acc + Math.max(8, g.y1 - g.y0), 0) / grp.length;
      if (Math.abs(cy - refY) <= Math.max(h, refH) * 0.6) {
        grp.push(box);
        placed = true;
        break;
      }
    }
    if (!placed) rawRowGroups.push([box]);
  }

  // Order rows top-to-bottom; inside each row sort left-to-right and split far-right corner metadata (e.g. dates)
  const rows: VisualRow[] = [];
  for (const grp of rawRowGroups) {
    grp.sort((a, b) => a.x0 - b.x0);
    let current: OcrTextBox[] = [grp[0]];
    const flush = (seg: OcrTextBox[]) => {
      const y0 = Math.min(...seg.map((s) => s.y0));
      const y1 = Math.max(...seg.map((s) => s.y1));
      rows.push({
        text: seg.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim(),
        x0: Math.min(...seg.map((s) => s.x0)),
        x1: Math.max(...seg.map((s) => s.x1)),
        y0,
        y1,
        height: Math.max(8, y1 - y0),
      });
    };

    for (let i = 1; i < grp.length; i++) {
      const prev = current[current.length - 1];
      const cur = grp[i];
      const gap = cur.x0 - prev.x1;
      const isCornerMeta =
        pageWidth > 0 &&
        gap > pageWidth * 0.2 &&
        (STANDALONE_DATE_SHAPE_RE.test(cur.text) ||
          (cur.x0 > pageWidth * 0.65 && cur.text.length <= 16));
      if (isCornerMeta) {
        flush(current);
        current = [cur];
      } else {
        current.push(cur);
      }
    }
    flush(current);
  }

  // Compute median line height for adaptive wrap vs paragraph-gap detection
  const heights = rows.map((r) => r.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 24;

  const blocks: Array<{ text: string; linesAfterBlank: boolean }> = [];
  let prevRow: VisualRow | null = null;
  let prevStartedBullet = false;
  let prevLineX0 = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const isBullet = BULLET_START_RE.test(row.text);
    const isDate = STANDALONE_DATE_SHAPE_RE.test(row.text);

    if (!prevRow) {
      blocks.push({ text: row.text, linesAfterBlank: false });
      prevRow = row;
      prevStartedBullet = isBullet;
      prevLineX0 = row.x0;
      continue;
    }

    const vGap = row.y0 - prevRow.y1;
    const prevText = blocks[blocks.length - 1].text;
    const prevIsDate = STANDALONE_DATE_SHAPE_RE.test(prevText);
    const prevIsShortHeader =
      i <= 2 && prevText.length <= 42 && !BULLET_START_RE.test(prevText) && !/[.!?]$/.test(prevText);
    const tightWrap = vGap <= medH * 0.95;
    const prevEndsMidSentence = !/[.!?]$/.test(prevText);
    const indentedUnderBullet =
      prevStartedBullet && row.x0 >= prevLineX0 + medH * 0.25 && vGap <= medH * 1.1;

    const shouldJoin =
      !isBullet &&
      !isDate &&
      !prevIsDate &&
      !prevIsShortHeader &&
      tightWrap &&
      (prevEndsMidSentence || indentedUnderBullet);

    if (shouldJoin) {
      blocks[blocks.length - 1].text = `${prevText} ${row.text}`.replace(/\s+/g, " ").trim();
      prevRow = row;
    } else {
      const addBlank = vGap > medH * 1.35 || prevIsDate;
      blocks.push({ text: row.text, linesAfterBlank: addBlank });
      prevRow = row;
      prevStartedBullet = isBullet;
      prevLineX0 = row.x0;
    }
  }

  const outLines: string[] = [];
  const textParts: string[] = [];
  for (const b of blocks) {
    if (b.linesAfterBlank && textParts.length > 0 && textParts[textParts.length - 1] !== "") {
      textParts.push("");
    }
    textParts.push(b.text);
    outLines.push(b.text);
  }

  return {
    text: textParts.join("\n").trim(),
    lines: outLines,
  };
}

// --- Browser runtime (lazy-loaded on first offline OCR call) ---

type OrtModule = typeof import("onnxruntime-web/wasm");

interface LoadedOfflineOcrRuntime {
  ort: OrtModule;
  detSession: import("onnxruntime-web/wasm").InferenceSession;
  recSession: import("onnxruntime-web/wasm").InferenceSession;
  chars: readonly string[];
}

let runtimePromise: Promise<LoadedOfflineOcrRuntime> | null = null;

async function fetchCachedBytes(url: string): Promise<Uint8Array> {
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(OCR_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        return new Uint8Array(await cached.arrayBuffer());
      }
      const fresh = await fetch(url);
      if (!fresh.ok) {
        throw new Error(`Model download failed (${fresh.status}) for ${url}`);
      }
      try {
        await cache.put(url, fresh.clone());
      } catch {
        // Quota or private-mode Cache API failure — still use downloaded bytes in memory
      }
      return new Uint8Array(await fresh.arrayBuffer());
    } catch (err) {
      // Fall through to plain fetch if Cache API itself is restricted
      if (err instanceof Error && err.message.startsWith("Model download failed")) throw err;
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model download failed (${res.status}) for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function getOfflineOcrRuntime(
  onProgress?: (status: string) => void,
): Promise<LoadedOfflineOcrRuntime> {
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    try {
      onProgress?.("Loading offline OCR (~22 MB, cached once)…");
      const [ort, detBytes, recBytes, cfgBytes] = await Promise.all([
        import("onnxruntime-web/wasm"),
        fetchCachedBytes(DET_MODEL_URL),
        fetchCachedBytes(REC_MODEL_URL),
        fetchCachedBytes(REC_CONFIG_URL),
      ]);

      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;

      onProgress?.("Initializing offline OCR engine…");
      const [detSession, recSession] = await Promise.all([
        ort.InferenceSession.create(detBytes, { executionProviders: ["wasm"] }),
        ort.InferenceSession.create(recBytes, { executionProviders: ["wasm"] }),
      ]);
      const chars = parsePaddleCharDict(new TextDecoder("utf-8").decode(cfgBytes));
      return { ort, detSession, recSession, chars };
    } catch (err) {
      runtimePromise = null;
      throw err;
    }
  })();
  return runtimePromise;
}

async function loadDataUrlToCanvas(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("Could not decode image for offline OCR."));
    i.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D unavailable for offline OCR.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  return canvas;
}

function getResizedImageData(
  source: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D unavailable.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, dw, dh);
  return ctx.getImageData(0, 0, dw, dh).data;
}

async function recognizeSinglePage(
  runtime: LoadedOfflineOcrRuntime,
  dataUrl: string,
): Promise<{ text: string; lines: string[] }> {
  const { ort, detSession, recSession, chars } = runtime;
  const srcCanvas = await loadDataUrlToCanvas(dataUrl);
  const srcW = srcCanvas.width;
  const srcH = srcCanvas.height;

  // 1. Text-line detection (PP-OCRv6_tiny_det)
  const scale = Math.min(1, DET_MAX_SIDE / Math.max(srcW, srcH));
  const dw = Math.max(32, Math.round((srcW * scale) / 32) * 32);
  const dh = Math.max(32, Math.round((srcH * scale) / 32) * 32);
  const detPixels = getResizedImageData(srcCanvas, 0, 0, srcW, srcH, dw, dh);

  const detMean = [0.485, 0.456, 0.406];
  const detStd = [0.229, 0.224, 0.225];
  const detPlane = dw * dh;
  const detInput = new Float32Array(3 * detPlane);
  for (let i = 0; i < detPlane; i++) {
    const off = i * 4;
    // PaddleOCR expects BGR channel order
    detInput[i] = (detPixels[off + 2] / 255 - detMean[0]) / detStd[0];
    detInput[detPlane + i] = (detPixels[off + 1] / 255 - detMean[1]) / detStd[1];
    detInput[2 * detPlane + i] = (detPixels[off] / 255 - detMean[2]) / detStd[2];
  }

  const detOut = await detSession.run({
    [detSession.inputNames[0]]: new ort.Tensor("float32", detInput, [1, 3, dh, dw]),
  });
  const probMap = detOut[detSession.outputNames[0]].data as Float32Array;
  const rawBoxes = extractDbNetBoxes(probMap, dw, dh);
  if (rawBoxes.length === 0) return { text: "", lines: [] };

  // 2. Line recognition (PP-OCRv6_small_rec)
  const scaleX = srcW / dw;
  const scaleY = srcH / dh;
  const recognized: OcrTextBox[] = [];

  for (const box of rawBoxes) {
    const x0 = Math.max(0, Math.floor(box.x0 * scaleX));
    const y0 = Math.max(0, Math.floor(box.y0 * scaleY));
    const x1 = Math.min(srcW, Math.ceil(box.x1 * scaleX));
    const y1 = Math.min(srcH, Math.ceil(box.y1 * scaleY));
    const cw = x1 - x0;
    const ch = y1 - y0;
    if (cw < 4 || ch < 4) continue;

    const rw = Math.max(16, Math.min(REC_MAX_WIDTH, Math.ceil((cw / ch) * REC_HEIGHT)));
    const cropPixels = getResizedImageData(srcCanvas, x0, y0, cw, ch, rw, REC_HEIGHT);
    const recPlane = REC_HEIGHT * rw;
    const recInput = new Float32Array(3 * recPlane);
    for (let i = 0; i < recPlane; i++) {
      const off = i * 4;
      recInput[i] = (cropPixels[off + 2] / 255 - 0.5) / 0.5;
      recInput[recPlane + i] = (cropPixels[off + 1] / 255 - 0.5) / 0.5;
      recInput[2 * recPlane + i] = (cropPixels[off] / 255 - 0.5) / 0.5;
    }

    const recOut = await recSession.run({
      [recSession.inputNames[0]]: new ort.Tensor("float32", recInput, [1, 3, REC_HEIGHT, rw]),
    });
    const outTensor = recOut[recSession.outputNames[0]];
    const timesteps = Number(outTensor.dims[1] ?? 0);
    const vocabSize = Number(outTensor.dims[2] ?? 0);
    const decoded = decodeCtcGreedy(outTensor.data as Float32Array, timesteps, vocabSize, chars);
    if (decoded.text) {
      recognized.push({
        text: decoded.text,
        x0,
        y0,
        x1,
        y1,
        confidence: decoded.confidence,
      });
    }
  }

  return reconstructOcrLayout(recognized, srcW);
}

/**
 * Run 100% client-side offline OCR across 1..N notebook page images.
 * Downloads & caches ONNX weights once on first invocation; subsequent runs work offline.
 */
export async function runBrowserOfflineOcr(
  pages: readonly OfflineOcrPageInput[],
  options: { onProgress?: (status: string) => void } = {},
): Promise<OfflineOcrResult> {
  if (pages.length === 0) return { text: "", lines: [], linePages: [] };
  const runtime = await getOfflineOcrRuntime(options.onProgress);

  const allParagraphs: string[] = [];
  const allLines: string[] = [];
  const allLinePages: number[] = [];

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    options.onProgress?.(`Reading page ${i + 1}/${pages.length} offline…`);
    const res = await recognizeSinglePage(runtime, p.dataUrl);
    if (res.text) allParagraphs.push(res.text);
    for (const ln of res.lines) {
      allLines.push(ln);
      allLinePages.push(p.page);
    }
  }

  return {
    text: allParagraphs.join("\n\n").trim(),
    lines: allLines,
    linePages: allLinePages,
  };
}
