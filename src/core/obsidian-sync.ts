/**
 * Zero-account local folder & Obsidian vault sync for Interleaf.
 *
 * Uses the browser's File System Access API (`showDirectoryPicker`) when available
 * to sync `study.leaf` alongside clean Obsidian Markdown notes (`Index.md`,
 * `Books/<Book>.md`, `Chains/<Chain>.md`) directly to a folder on disk.
 *
 * - Never sends user data to any server.
 * - Uses 3-way semantic `.leaf` merge when `study.leaf` on disk was edited externally
 *   (e.g. via CLI, VS Code, or an AI agent).
 * - Imports user-authored `.md` notes in the folder without duplicating generated notes.
 */

import { exportToObsidianVault } from "./exporters";
import { formatDocument } from "./format";
import { importToLeaf } from "./importers";
import { parseDocument } from "./parser";
import { matchBuiltInPreset } from "./presets";
import { mergeLeafForSync } from "./sync-merge";
import { combineDocumentsToSource, hasSemanticLeafChanges, type LeafSourceFile } from "./workspace";

export interface ObsidianFolderHandleLike {
  readonly name: string;
  queryPermission?: (desc?: { mode?: "read" | "readwrite" }) => Promise<"granted" | "denied" | "prompt">;
  requestPermission?: (desc?: { mode?: "read" | "readwrite" }) => Promise<"granted" | "denied" | "prompt">;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<ObsidianFileHandleLike>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<ObsidianFolderHandleLike>;
  entries?: () => AsyncIterable<[string, ObsidianEntryHandleLike]>;
}

export interface ObsidianFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: string | Blob | BufferSource): Promise<void>;
    close(): Promise<void>;
  }>;
}

export type ObsidianEntryHandleLike =
  | ObsidianFileHandleLike
  | (ObsidianFolderHandleLike & { readonly kind: "directory" });

export interface ObsidianFolderConfig {
  readonly folderName: string;
  readonly lastSyncedAt: number | null;
  readonly baseSource: string | null;
}

export interface ObsidianSyncOutcome {
  readonly ok: boolean;
  readonly folderName: string | null;
  readonly source: string | null;
  readonly filesWritten: number;
  readonly bookCount: number;
  readonly chainCount: number;
  readonly importedMdCount: number;
  readonly lastSyncedAt: number | null;
  readonly error: string | null;
}

export function supportsLocalFolderSync(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function"
  );
}

export async function pickLocalObsidianFolder(): Promise<ObsidianFolderHandleLike> {
  const picker = (
    window as unknown as {
      showDirectoryPicker?: (opts?: { id?: string; mode?: "read" | "readwrite" }) => Promise<ObsidianFolderHandleLike>;
    }
  ).showDirectoryPicker;
  if (!picker) {
    throw new Error("Folder sync requires a Chromium browser (Chrome, Edge, Arc, or Brave). Use Export .md or the CLI on this browser.");
  }
  return picker({ id: "interleaf-obsidian", mode: "readwrite" });
}

async function ensureReadWritePermission(handle: ObsidianFolderHandleLike): Promise<boolean> {
  if (handle.queryPermission) {
    const q = await handle.queryPermission({ mode: "readwrite" });
    if (q === "granted") return true;
  }
  if (handle.requestPermission) {
    const r = await handle.requestPermission({ mode: "readwrite" });
    return r === "granted";
  }
  return true;
}

async function readTextFileIfExists(
  dir: ObsidianFolderHandleLike,
  filename: string,
): Promise<string | null> {
  try {
    const fh = await dir.getFileHandle(filename);
    const file = await fh.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

async function writeTextFileAtRelPath(
  root: ObsidianFolderHandleLike,
  relPath: string,
  content: string,
): Promise<void> {
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length === 0) return;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fh.createWritable();
  await writable.write(content);
  await writable.close();
}

async function collectUserMarkdownNotes(
  dir: ObsidianFolderHandleLike,
  prefix = "",
  depth = 0,
): Promise<Array<{ name: string; content: string }>> {
  const out: Array<{ name: string; content: string }> = [];
  if (!dir.entries || depth > 3) return out;

  for await (const [name, entry] of dir.entries()) {
    if (name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === "directory") {
      if (name === "Chains" || name === "node_modules") continue;
      const nested = await collectUserMarkdownNotes(entry, rel, depth + 1);
      out.push(...nested);
    } else if (entry.kind === "file") {
      const low = name.toLowerCase();
      if (!low.endsWith(".md") && !low.endsWith(".markdown")) continue;
      if (low === "index.md" || low === "readme.md") continue;
      try {
        const file = await entry.getFile();
        if (file.size > 1_000_000) continue;
        const text = await file.text();
        // Skip untouched generated vault notes to avoid unnecessary churn
        if (text.includes("interleaf-generated: true")) continue;
        out.push({ name: rel, content: text });
      } catch {
        // Skip unreadable entries
      }
    }
  }
  return out;
}

/**
 * Performs a clean two-way local sync between the active `.leaf` study and a
 * chosen local folder / Obsidian vault:
 * 1. Merges external edits from `study.leaf` on disk (3-way semantic merge).
 * 2. Imports any user-authored Markdown/Obsidian notes in the folder.
 * 3. Writes updated `study.leaf` + `Index.md` + `Books/*.md` + `Chains/*.md`.
 */
export async function syncLocalObsidianFolder(
  handle: ObsidianFolderHandleLike,
  localSource: string,
  baseSource: string | null,
): Promise<ObsidianSyncOutcome> {
  try {
    const granted = await ensureReadWritePermission(handle);
    if (!granted) {
      return {
        ok: false,
        folderName: handle.name,
        source: null,
        filesWritten: 0,
        bookCount: 0,
        chainCount: 0,
        importedMdCount: 0,
        lastSyncedAt: null,
        error: `Permission to write to "${handle.name}" was denied. Click Sync folder to grant access.`,
      };
    }

    // 1. Merge existing study.leaf on disk if present (never contaminate disk with a showcase preset,
    //    and preserve diskLeaf's authoritative header on initial link when `baseSource === null`).
    const localIsPreset = matchBuiltInPreset(localSource, hasSemanticLeafChanges) !== null;
    let nextSource = localIsPreset ? "" : localSource;
    const diskLeaf = await readTextFileIfExists(handle, "study.leaf");
    if (diskLeaf && diskLeaf.trim()) {
      if (!nextSource.trim()) {
        nextSource = formatDocument(diskLeaf);
      } else {
        const parsedDisk = parseDocument(diskLeaf);
        const diskEstablished =
          parsedDisk.artifacts.length + parsedDisk.chains.length + parsedDisk.rules.length > 0 ||
          Boolean(parsedDisk.header.title?.trim());
        const merged =
          baseSource === null && diskEstablished
            ? mergeLeafForSync(diskLeaf, nextSource, null, formatDocument)
            : mergeLeafForSync(nextSource, diskLeaf, baseSource, formatDocument);
        nextSource = merged.merged;
      }
    } else if (!nextSource.trim()) {
      nextSource = localSource;
    }

    // 2. Import user-authored Markdown notes in the folder
    const userNotes = await collectUserMarkdownNotes(handle);
    let importedMdCount = 0;
    if (userNotes.length > 0) {
      const layers: LeafSourceFile[] = [{ name: "study.leaf", source: nextSource }];
      for (const note of userNotes) {
        const res = importToLeaf(note.content, {
          format: "obsidian",
          filename: note.name,
        });
        if (res.importedMarks + res.importedNotes + res.importedXrefs + res.importedReads > 0) {
          layers.push({ name: note.name, source: res.source });
          importedMdCount++;
        }
      }
      if (layers.length > 1) {
        nextSource = combineDocumentsToSource(layers, { dedupe: true }).source;
      }
    }

    // 3. Write canonical study.leaf + Obsidian vault notes
    await writeTextFileAtRelPath(handle, "study.leaf", nextSource);
    const vault = exportToObsidianVault(nextSource, {
      wikilinks: true,
      includeRules: true,
      includeFrontmatter: true,
    });
    for (const f of vault.files) {
      await writeTextFileAtRelPath(handle, f.path, f.content);
    }

    const now = Date.now();
    return {
      ok: true,
      folderName: handle.name,
      source: nextSource,
      filesWritten: vault.files.length + 1,
      bookCount: vault.bookCount,
      chainCount: vault.chainCount,
      importedMdCount,
      lastSyncedAt: now,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      folderName: handle.name,
      source: null,
      filesWritten: 0,
      bookCount: 0,
      chainCount: 0,
      importedMdCount: 0,
      lastSyncedAt: null,
      error: err instanceof Error ? err.message : "Could not sync local folder.",
    };
  }
}
