/**
 * Zero-dependency reMarkable `.rmdoc` (ZIP archive) & exported text/Markdown parser.
 *
 * - For reMarkable converted-text / Markdown exports (`.txt`, `.md`), extracts clean verbatim lines
 *   preserving headings and cross-references with 0% OCR loss.
 * - For `.rmdoc` / `.zip` archives, reads the ZIP central directory using Web `DecompressionStream`
 *   (zero external deps) to extract document title, page count, embedded `.txt`/`.md` sidecars,
 *   and detect raw `.rm` vector stroke pages.
 */

export interface RemarkableParseResult {
  readonly title: string;
  readonly lines: readonly string[];
  readonly pageCount: number;
  readonly hasRawStrokePages: boolean;
  readonly rawStrokePageCount: number;
}

const dec = new TextDecoder("utf-8", { fatal: false });

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  writer.write(copy).catch(() => {});
  writer.close().catch(() => {});
  const out = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(out);
}

/** Minimal pure-TS ZIP reader (STORE=0 and DEFLATE=8) for `.rmdoc` archives. */
export async function readZipEntries(buffer: ArrayBuffer | Uint8Array): Promise<Map<string, Uint8Array>> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory record (0x06054b50)
  let eocd = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error("Invalid .rmdoc archive (missing ZIP end-of-central-directory signature).");
  }

  const entryCount = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const entries = new Map<string, Uint8Array>();

  for (let idx = 0; idx < entryCount; idx++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, compSlice);
    } else if (method === 8) {
      entries.set(name, await inflateRaw(compSlice));
    }
  }

  return entries;
}

/** Parse plain text or Markdown exported from reMarkable ("Convert to text"). */
export function parseRemarkableText(text: string, fallbackTitle = "reMarkable Notes"): RemarkableParseResult {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !/^[-_=]{3,}$/.test(ln));

  return {
    title: fallbackTitle,
    lines,
    pageCount: 1,
    hasRawStrokePages: false,
    rawStrokePageCount: 0,
  };
}

/** Parse a reMarkable `.rmdoc` ZIP bundle cleanly in browser or Worker. */
export async function parseRemarkableRmdoc(
  buffer: ArrayBuffer | Uint8Array,
  filename = "notebook.rmdoc",
): Promise<RemarkableParseResult> {
  const entries = await readZipEntries(buffer);
  let title = filename.replace(/\.(rmdoc|zip)$/i, "");
  let pageCount = 0;
  let rawStrokePageCount = 0;
  const extractedLines: string[] = [];

  for (const [name, payload] of entries.entries()) {
    if (name.endsWith(".metadata")) {
      try {
        const meta = JSON.parse(dec.decode(payload)) as { visibleName?: string };
        if (meta.visibleName?.trim()) title = meta.visibleName.trim();
      } catch {
        // ignore malformed metadata
      }
    } else if (name.endsWith(".content")) {
      try {
        const content = JSON.parse(dec.decode(payload)) as {
          pageCount?: number;
          pages?: unknown[];
          cPages?: { pages?: unknown[] };
        };
        pageCount =
          content.cPages?.pages?.length ?? content.pages?.length ?? content.pageCount ?? pageCount;
      } catch {
        // ignore malformed content manifest
      }
    } else if (name.endsWith(".rm")) {
      rawStrokePageCount++;
    } else if (name.endsWith(".txt") || name.endsWith(".md")) {
      const text = dec.decode(payload);
      extractedLines.push(...parseRemarkableText(text, title).lines);
    }
  }

  return {
    title,
    lines: extractedLines,
    pageCount: Math.max(pageCount, rawStrokePageCount, extractedLines.length > 0 ? 1 : 0),
    hasRawStrokePages: rawStrokePageCount > 0,
    rawStrokePageCount,
  };
}
