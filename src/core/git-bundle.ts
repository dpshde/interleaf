/**
 * Zero-dependency Git v2 Bundle (.bundle) builder using only standard Web Crypto (SHA-1)
 * and Web Streams (`CompressionStream("deflate")`).
 *
 * Exports a real, full-history standard Git repository from plain `.leaf` snapshots:
 *   `git clone interleaf-study.bundle my-bible-study`
 *
 * Zero server, zero accounts, zero npm dependencies, zero vendor lock-in.
 */

export interface StudyCommitFile {
  readonly path: string;
  readonly content: string;
}

export interface StudyCommitInput {
  readonly message: string;
  readonly timestampSec: number;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly files: readonly StudyCommitFile[];
}

export interface BuiltGitBundle {
  readonly headSha: string;
  readonly commitCount: number;
  readonly objectCount: number;
  readonly bytes: Uint8Array;
}

const enc = new TextEncoder();

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha1Raw(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-1", copy);
  return new Uint8Array(digest);
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * Pure RFC 1950 zlib stream using uncompressed DEFLATE stored blocks (BTYPE=00).
 * Valid in every zlib / Git implementation with zero runtime dependencies.
 */
function zlibStored(data: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blocks = Math.max(1, Math.ceil(data.byteLength / MAX_BLOCK));
  const out = new Uint8Array(2 + data.byteLength + blocks * 5 + 4);
  let pos = 0;
  // Standard zlib header (CMF=0x78 deflate 32K window, FLG=0x01 check bits)
  out[pos++] = 0x78;
  out[pos++] = 0x01;

  let offset = 0;
  for (let i = 0; i < blocks; i++) {
    const len = Math.min(MAX_BLOCK, data.byteLength - offset);
    const isFinal = i === blocks - 1 ? 1 : 0;
    const nlen = (~len) & 0xffff;
    out[pos++] = isFinal; // BFINAL=isFinal, BTYPE=00 (stored)
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(data.subarray(offset, offset + len), pos);
      pos += len;
      offset += len;
    }
  }

  const crc = adler32(data);
  out[pos++] = (crc >>> 24) & 0xff;
  out[pos++] = (crc >>> 16) & 0xff;
  out[pos++] = (crc >>> 8) & 0xff;
  out[pos++] = crc & 0xff;
  return out;
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.CompressionStream === "function") {
    try {
      const cs = new globalThis.CompressionStream("deflate");
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      const writeDone = writer.write(copy).then(() => writer.close());
      const reader = cs.readable.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      await writeDone;
      return concatBytes(chunks);
    } catch {
      // Fall through to pure RFC 1950 zlib stored stream
    }
  }
  return zlibStored(data);
}

function encodePackObjectHeader(typeNum: 1 | 2 | 3, uncompressedLen: number): Uint8Array {
  const out: number[] = [];
  let size = uncompressedLen;
  let first = ((typeNum & 0x07) << 4) | (size & 0x0f);
  size = Math.floor(size / 16);
  if (size > 0) first |= 0x80;
  out.push(first);
  while (size > 0) {
    let b = size & 0x7f;
    size = Math.floor(size / 128);
    if (size > 0) b |= 0x80;
    out.push(b);
  }
  return new Uint8Array(out);
}

function uint32BE(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  buf[0] = (n >>> 24) & 0xff;
  buf[1] = (n >>> 16) & 0xff;
  buf[2] = (n >>> 8) & 0xff;
  buf[3] = n & 0xff;
  return buf;
}

function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "study.leaf";
  const clean = base.replace(/[\0\r\n]/g, "").trim();
  return clean && clean !== "." && clean !== ".." ? clean : "study.leaf";
}

function sanitizeGitIdentity(raw: string, fallback: string): string {
  const clean = raw.replace(/[<>\r\n]/g, "").trim();
  return clean || fallback;
}

interface GitObject {
  readonly shaHex: string;
  readonly shaRaw: Uint8Array;
  readonly typeNum: 1 | 2 | 3; // 1=commit, 2=tree, 3=blob
  readonly content: Uint8Array;
}

async function makeGitObject(
  typeName: "commit" | "tree" | "blob",
  typeNum: 1 | 2 | 3,
  content: Uint8Array,
): Promise<GitObject> {
  const header = enc.encode(`${typeName} ${content.byteLength}\0`);
  const full = concatBytes([header, content]);
  const shaRaw = await sha1Raw(full);
  return {
    shaHex: toHex(shaRaw),
    shaRaw,
    typeNum,
    content,
  };
}

/**
 * Builds a complete, valid Git v2 bundle containing the full linear commit history
 * of one or more `.leaf` files on `refs/heads/main` and `HEAD`.
 */
export async function buildGitBundle(
  commits: readonly StudyCommitInput[],
  branch: string = "main",
): Promise<BuiltGitBundle> {
  if (commits.length === 0) {
    throw new Error("Cannot build a Git bundle with zero commits.");
  }

  const objectsBySha = new Map<string, GitObject>();
  const recordObj = (obj: GitObject) => {
    if (!objectsBySha.has(obj.shaHex)) objectsBySha.set(obj.shaHex, obj);
  };

  let parentSha: string | null = null;

  for (const c of commits) {
    // 1. Deduplicate and sort tree entries in Git byte order
    const fileMap = new Map<string, string>();
    for (const f of c.files) {
      fileMap.set(sanitizeFilename(f.path), f.content);
    }
    const sortedNames = [...fileMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const treeParts: Uint8Array[] = [];
    for (const name of sortedNames) {
      const blob = await makeGitObject("blob", 3, enc.encode(fileMap.get(name)!));
      recordObj(blob);
      treeParts.push(enc.encode(`100644 ${name}\0`), blob.shaRaw);
    }

    const treeObj = await makeGitObject("tree", 2, concatBytes(treeParts));
    recordObj(treeObj);

    const authorName = sanitizeGitIdentity(c.authorName, "Interleaf User");
    const authorEmail = sanitizeGitIdentity(c.authorEmail, "study@interleaf.local");
    const ts = Math.max(0, Math.floor(c.timestampSec));
    const msg = (c.message.trim() || "Study snapshot") + "\n";

    const commitLines = [`tree ${treeObj.shaHex}`];
    if (parentSha) commitLines.push(`parent ${parentSha}`);
    commitLines.push(`author ${authorName} <${authorEmail}> ${ts} +0000`);
    commitLines.push(`committer ${authorName} <${authorEmail}> ${ts} +0000`);
    commitLines.push("");
    commitLines.push(msg);

    const commitObj = await makeGitObject("commit", 1, enc.encode(commitLines.join("\n")));
    recordObj(commitObj);
    parentSha = commitObj.shaHex;
  }

  const headSha = parentSha!;
  const uniqueObjects = [...objectsBySha.values()];

  // 2. Build PACK v2 payload
  const packParts: Uint8Array[] = [
    enc.encode("PACK"),
    uint32BE(2),
    uint32BE(uniqueObjects.length),
  ];

  for (const obj of uniqueObjects) {
    const hdr = encodePackObjectHeader(obj.typeNum, obj.content.byteLength);
    const compressed = await zlibDeflate(obj.content);
    packParts.push(hdr, compressed);
  }

  const packBody = concatBytes(packParts);
  const packTrailer = await sha1Raw(packBody);

  // 3. Wrap with Git v2 bundle header
  const bundleHeader = enc.encode(
    `# v2 git bundle\n${headSha} HEAD\n${headSha} refs/heads/${branch}\n\n`,
  );

  const bytes = concatBytes([bundleHeader, packBody, packTrailer]);
  return {
    headSha,
    commitCount: commits.length,
    objectCount: uniqueObjects.length,
    bytes,
  };
}
