/**
 * Zero-dependency file classification and clipboard/drag-drop extraction for Interleaf Capture.
 * Supports pasting, dropping, or selecting `.note`, `.mark`, `.rmdoc`, images (`.png`, `.jpg`,
 * `.jpeg`, `.webp`, screenshots), and `.txt`/`.md` notes.
 */

export type SupportedFileKind = "supernote" | "remarkable_rmdoc" | "image" | "text" | "email";

export interface FileLike {
  readonly name: string;
  readonly type: string;
  readonly size?: number;
  readonly lastModified?: number;
}

export interface DataTransferItemLike<F extends FileLike = File> {
  readonly kind: string;
  readonly type: string;
  getAsFile(): F | null;
}

export interface DataTransferLike<F extends FileLike = File> {
  readonly files?: ArrayLike<F> | null;
  readonly items?: ArrayLike<DataTransferItemLike<F>> | null;
}

const SUPERNOTE_EXT_RE = /\.(?:note|mark)$/i;
const RMDOC_EXT_RE = /\.rmdoc$/i;
const EML_EXT_RE = /\.eml$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)$/i;
const TEXT_EXT_RE = /\.(?:txt|md|markdown)$/i;
const GENERIC_CLIPBOARD_NAME_RE = /^(?:image|blob|screenshot|pasted[-_\s]?image)(?:\s*\(\d+\))?$/i;

export const SUPPORTED_FILE_HINT = ".note, .mark, .rmdoc, .eml, .png, .jpg, .webp, .txt, or .md";

/** Classify a file by extension and MIME type; returns `null` for unsupported binary formats. */
export function classifySupportedFile(file: FileLike): SupportedFileKind | null {
  const name = (file.name ?? "").trim().toLowerCase();
  const mime = (file.type ?? "").trim().toLowerCase();

  if (SUPERNOTE_EXT_RE.test(name)) return "supernote";
  if (RMDOC_EXT_RE.test(name)) return "remarkable_rmdoc";
  if (EML_EXT_RE.test(name) || mime === "message/rfc822") return "email";
  if (IMAGE_EXT_RE.test(name)) return "image";
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return "image";
  if (TEXT_EXT_RE.test(name)) return "text";
  if (!name && (mime === "text/plain" || mime === "text/markdown")) return "text";
  return null;
}

/** Derive a clean capture title from a file name, replacing generic clipboard names like `image.png`. */
export function deriveFileTitle(file: FileLike, fallback = "Pasted Note"): string {
  const stem = (file.name ?? "")
    .trim()
    .replace(/\.(?:note|mark|rmdoc|eml|png|jpe?g|webp|gif|bmp|txt|md|markdown)$/i, "")
    .trim();
  if (!stem || GENERIC_CLIPBOARD_NAME_RE.test(stem)) return fallback;
  return stem;
}

/**
 * Extract deduplicated `File` objects from a `ClipboardEvent.clipboardData` or `DragEvent.dataTransfer`.
 * Checks both `items` (`kind === "file"`) and `files` because browsers vary across screenshots vs Finder copies.
 */
export function extractTransferFiles<F extends FileLike = File>(
  dt: DataTransferLike<F> | null | undefined,
): F[] {
  if (!dt) return [];
  const out: F[] = [];
  const seen = new Set<string>();
  const add = (f: F | null | undefined) => {
    if (!f) return;
    const key = `${f.name}|${f.type}|${f.size ?? -1}|${f.lastModified ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(f);
  };

  if (dt.items) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item && item.kind === "file") {
        add(item.getAsFile());
      }
    }
  }
  if (dt.files) {
    for (let i = 0; i < dt.files.length; i++) {
      add(dt.files[i]);
    }
  }
  return out;
}

export type PartitionedFiles<F extends FileLike = File> =
  | { readonly kind: "empty" }
  | { readonly kind: "unsupported"; readonly names: readonly string[] }
  | { readonly kind: "single"; readonly file: F; readonly fileKind: SupportedFileKind }
  | { readonly kind: "image_batch"; readonly files: readonly F[] };

/**
 * Partition pasted/dropped/selected files into a single supported file, a multi-page image batch,
 * or an unsupported-file error list (ignoring OS clutter like `.DS_Store` when valid files exist).
 */
export function partitionInputFiles<F extends FileLike = File>(
  files: readonly F[],
): PartitionedFiles<F> {
  if (files.length === 0) return { kind: "empty" };

  const supported: Array<{ file: F; fileKind: SupportedFileKind }> = [];
  const unsupportedNames: string[] = [];

  for (const file of files) {
    const fileKind = classifySupportedFile(file);
    if (fileKind) {
      supported.push({ file, fileKind });
    } else if (file.name && file.name !== ".DS_Store") {
      unsupportedNames.push(file.name);
    } else if (!file.name) {
      unsupportedNames.push(file.type || "clipboard item");
    }
  }

  if (supported.length === 0) {
    return { kind: "unsupported", names: unsupportedNames.length > 0 ? unsupportedNames : ["file"] };
  }

  const images = supported.filter((s) => s.fileKind === "image").map((s) => s.file);
  if (images.length > 1 && images.length === supported.length) {
    const sorted = [...images].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
    return { kind: "image_batch", files: sorted };
  }

  return { kind: "single", file: supported[0].file, fileKind: supported[0].fileKind };
}

/**
 * Decide whether a paste event carrying `files` should be handled as a file import rather than
 * falling back to plain text paste (guards against rich-text apps like Word/Excel that attach
 * a generic `image.png` preview alongside copied prose when pasting inside a text editor).
 */
export function shouldTreatPasteAsFile(
  files: readonly FileLike[],
  plainText: string,
  targetIsTextInput: boolean,
): boolean {
  if (files.length === 0) return false;
  if (!targetIsTextInput) return true;
  const trimmed = plainText.trim();
  if (!trimmed) return true;

  // If any file is non-image (.note, .mark, .rmdoc, .txt, .md) or has a real non-generic name
  // (e.g. Finder copy of `HV 12-20.png`), always treat as file paste.
  for (const f of files) {
    const kind = classifySupportedFile(f);
    if (kind !== "image") return true;
    const stem = (f.name ?? "")
      .trim()
      .replace(/\.(?:png|jpe?g|webp|gif|bmp)$/i, "")
      .trim();
    if (stem && !GENERIC_CLIPBOARD_NAME_RE.test(stem)) return true;
  }

  // Generic clipboard image (e.g. `image.png`): treat as file if plainText is just the filename or an image URL.
  if (files.some((f) => f.name && trimmed === f.name.trim())) return true;
  if (/^(?:https?|file):\/\/\S+$/i.test(trimmed)) return true;

  // Otherwise the user copied rich prose (e.g. from Word/Excel) into a text input — keep text paste.
  return false;
}

