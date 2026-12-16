import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import type { StudyCommitInput } from "./core/git-bundle";
import { loadFullBsbCorpus, loadKjvTranslation } from "./demo-provider";
import { ensureFontStylesheet, ensureStudyTools, ensureWasmReady } from "./study-tools-loader";

const STORAGE_KEY = "interleaf.workspace.v1";
const MAX_SAVED_COMMITS = 25;

export interface SavedOverlayLayer {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly enabled: boolean;
}

export interface SavedCommit {
  readonly id: string;
  readonly message: string;
  readonly timestampSec: number;
  readonly source: string;
  readonly layers: readonly SavedOverlayLayer[];
}

export type SavedReadingFont = "newsreader" | "literata" | "sans" | "mono";
export type SavedOrderMode = "canonical" | "chronological" | "recent" | "date-added" | "date-modified";

export interface SavedWorkspace {
  readonly source: string;
  readonly layers?: readonly SavedOverlayLayer[];
  readonly commits?: readonly SavedCommit[];
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly theme: "paper" | "ink";
  readonly font?: SavedReadingFont;
  readonly orderMode?: SavedOrderMode;
}

export function loadSavedWorkspace(): Partial<SavedWorkspace> | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedWorkspace>;
    if (!parsed || typeof parsed.source !== "string" || !parsed.source.trim()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeWorkspaceToStorage(payload: SavedWorkspace): void {
  try {
    const trimmed: SavedWorkspace = {
      ...payload,
      commits: payload.commits ? payload.commits.slice(-MAX_SAVED_COMMITS) : undefined,
    };
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore private browsing / storage quota errors gracefully
  }
}

export function saveWorkspacePatch(
  patch: Partial<SavedWorkspace>,
  fallbackSource: string,
  fallbackChapter: string,
): Partial<SavedWorkspace> {
  const existing = loadSavedWorkspace() ?? {};
  const merged: SavedWorkspace = {
    source: fallbackSource,
    currentChapter: fallbackChapter,
    translation: "BSB",
    viewV11n: "eng",
    layout: "paragraph",
    theme: "paper",
    ...existing,
    ...patch,
  };
  writeWorkspaceToStorage(merged);
  return merged;
}

// Debounced persistence (avoids synchronous JSON.stringify + disk writes on every keystroke)
let pendingSavePayload: SavedWorkspace | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenerRegistered = false;

function flushPendingSave(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const payload = pendingSavePayload;
  if (!payload) return;
  pendingSavePayload = null;
  writeWorkspaceToStorage(payload);
}

function scheduleSave(payload: SavedWorkspace): void {
  pendingSavePayload = payload;
  if (typeof window !== "undefined" && !flushListenerRegistered) {
    flushListenerRegistered = true;
    window.addEventListener("pagehide", flushPendingSave);
    window.addEventListener("beforeunload", flushPendingSave);
  }
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushPendingSave, 450);
}

const OverlayLayerSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  enabled: Schema.Boolean,
});

const CommitSchema = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  timestampSec: Schema.Number,
  source: Schema.String,
  layers: Schema.Array(OverlayLayerSchema),
});

export const SaveWorkspace = Command.make(
  "SaveWorkspace",
  {
    args: {
      source: Schema.String,
      layers: Schema.Array(OverlayLayerSchema),
      commits: Schema.Array(CommitSchema),
      currentChapter: Schema.String,
      translation: Schema.Literals(["BSB", "KJV"]),
      viewV11n: Schema.Literals(["eng", "org"]),
      layout: Schema.Literals(["paragraph", "vbv"]),
      theme: Schema.Literals(["paper", "ink"]),
      font: Schema.Literals(["newsreader", "literata", "sans", "mono"]),
      orderMode: Schema.Literals(["canonical", "chronological", "recent", "date-added", "date-modified"]),
    },
  },
  (args) =>
    Effect.sync(() => {
      scheduleSave(args);
      return Component.noop;
    }),
);

export const LoadFullBsb = Command.make("LoadFullBsb", {}, () =>
  Effect.promise(() => loadFullBsbCorpus()),
);

export const LoadKjv = Command.make("LoadKjv", {}, () =>
  Effect.promise(() => loadKjvTranslation()),
);

export const LoadStudyTools = Command.make("LoadStudyTools", {}, () =>
  Effect.promise(() => ensureStudyTools().then(() => true)),
);

let cachedSkillMd: string | null = null;

export const LoadSkillMd = Command.make("LoadSkillMd", {}, () =>
  Effect.promise(async () => {
    if (cachedSkillMd !== null) return cachedSkillMd;
    try {
      const resp = await fetch("/skills/interleaf/SKILL.md");
      if (resp.ok) {
        cachedSkillMd = await resp.text();
        return cachedSkillMd;
      }
    } catch {
      // Offline fallback below
    }
    return "# Interleaf Agent Skill\n\nFetch `/skills/interleaf/SKILL.md` for the full specification.";
  }),
);

export const LoadFontStyle = Command.make(
  "LoadFontStyle",
  { args: { family: Schema.Literals(["mono", "literata"]) } },
  ({ family }) =>
    Effect.sync(() => {
      ensureFontStylesheet(family);
      return Component.noop;
    }),
);

export const FormatWithWasm = Command.make(
  "FormatWithWasm",
  { args: { source: Schema.String } },
  ({ source }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      return tools.formatDocument(source);
    }),
);

export const OrderWithWasm = Command.make(
  "OrderWithWasm",
  {
    args: {
      source: Schema.String,
      mode: Schema.Literals(["canonical", "chronological", "recent", "date-added", "date-modified"]),
      commits: Schema.Array(CommitSchema),
      openScript: Schema.Boolean,
    },
  },
  ({ source, mode, commits, openScript }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      return {
        source: tools.orderDocument(source, mode, commits),
        mode,
        openScript,
      };
    }),
);

export const ImportWithWasm = Command.make(
  "ImportWithWasm",
  { args: { filename: Schema.String, content: Schema.String } },
  ({ filename, content }) =>
    Effect.promise(async () => {
      const tools = await ensureWasmReady();
      const imported = tools.importToLeaf(content, { filename });
      const counts: string[] = [];
      if (imported.importedMarks > 0) counts.push(`${imported.importedMarks} marks`);
      if (imported.importedNotes > 0) counts.push(`${imported.importedNotes} notes`);
      if (imported.importedXrefs > 0) counts.push(`${imported.importedXrefs} xrefs`);
      if (imported.importedReads > 0) counts.push(`${imported.importedReads} reads`);
      const summary = counts.length > 0 ? counts.join(" · ") : "0 artifacts detected";
      const defaultTag =
        imported.format === "leaf"
          ? ""
          : tools.normalizeTag(imported.format) ?? tools.tagFromFilename(filename) ?? "";
      return {
        filename,
        format: imported.format,
        leafSource: imported.source,
        tag: defaultTag,
        summary,
        warningCount: imported.warnings.length,
      };
    }),
);

export function downloadBlobFile(filename: string, data: string | Uint8Array, mime: string): void {
  let blobPart: BlobPart;
  if (typeof data === "string") {
    blobPart = data;
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    blobPart = copy;
  }
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportGitBundleFile(args: {
  readonly filename: string;
  readonly authorName: string;
  readonly commits: readonly SavedCommit[];
  readonly currentSource: string;
  readonly currentLayers: readonly SavedOverlayLayer[];
}): Promise<number> {
  const { buildGitBundle } = await import("./core/git-bundle");
  const cleanAuthor = args.authorName.replace(/^human:/, "").trim() || "Interleaf User";
  const authorEmail = `${cleanAuthor.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "study"}@interleaf.local`;

  const toFiles = (src: string, layers: readonly SavedOverlayLayer[]) => [
    { path: "study.leaf", content: src },
    ...layers.map((l) => ({
      path: l.name.endsWith(".leaf") ? l.name : `${l.name}.leaf`,
      content: l.source,
    })),
  ];

  const list: StudyCommitInput[] = args.commits.map((c) => ({
    message: c.message,
    timestampSec: c.timestampSec,
    authorName: cleanAuthor,
    authorEmail,
    files: toFiles(c.source, c.layers),
  }));

  const last = args.commits[args.commits.length - 1];
  const layersKey = (ls: readonly SavedOverlayLayer[]) =>
    ls.map((l) => `${l.name}:${l.source}`).join("\0");
  if (!last || last.source !== args.currentSource || layersKey(last.layers) !== layersKey(args.currentLayers)) {
    list.push({
      message: last ? "Working snapshot" : "Initial study snapshot",
      timestampSec: Math.floor(Date.now() / 1000),
      authorName: cleanAuthor,
      authorEmail,
      files: toFiles(args.currentSource, args.currentLayers),
    });
  }

  const bundle = await buildGitBundle(list, "main");
  const outName = args.filename.endsWith(".bundle") ? args.filename : `${args.filename}.bundle`;
  downloadBlobFile(outName, bundle.bytes, "application/octet-stream");
  return bundle.commitCount;
}

export const ExportLeafFile = Command.make(
  "ExportLeafFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const outName = filename.endsWith(".leaf") ? filename : `${filename}.leaf`;
      downloadBlobFile(outName, source, "text/plain;charset=utf-8");
      return Component.noop;
    }),
);

export const ExportGitBundle = Command.make(
  "ExportGitBundle",
  {
    args: {
      filename: Schema.String,
      authorName: Schema.String,
      commits: Schema.Array(CommitSchema),
      currentSource: Schema.String,
      currentLayers: Schema.Array(OverlayLayerSchema),
    },
  },
  (args) =>
    Effect.promise(async () => {
      await exportGitBundleFile(args);
      return Component.noop;
    }),
);

function fallbackCopy(text: string): void {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {
    // Ignore if browser blocks legacy copy
  }
  ta.remove();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    fallbackCopy(text);
    return true;
  } catch {
    return false;
  }
}

export const NavigateToUrl = Command.make(
  "NavigateToUrl",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      flushPendingSave();
      if (globalThis.window?.location) {
        globalThis.window.location.href = url;
      }
      return Component.noop;
    }),
);

export const CopyToClipboard = Command.make(
  "CopyToClipboard",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.sync(() => {
      void copyTextToClipboard(text);
      return Component.noop;
    }),
);

export const CopySkillFromUrl = Command.make("CopySkillFromUrl", {}, () =>
  Effect.promise(async () => {
    let text = cachedSkillMd;
    if (text === null) {
      try {
        const resp = await fetch("/skills/interleaf/SKILL.md");
        if (resp.ok) {
          text = await resp.text();
          cachedSkillMd = text;
        }
      } catch {
        // Ignore fetch errors
      }
    }
    if (text) {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    }
    return Component.noop;
  }),
);

export const CaptureSelectedPhrase = Command.make(
  "CaptureSelectedPhrase",
  {},
  () =>
    Effect.sync(() => {
      const text = globalThis.window?.getSelection?.()?.toString().trim() ?? "";
      return text.length >= 3 && text.length <= 120 ? text : null;
    }),
);

export interface ImportedDiskFile {
  readonly filename: string;
  readonly content: string;
}

export const ImportLeafFile = Command.make(
  "ImportLeafFile",
  {},
  () =>
    Effect.promise<ImportedDiskFile | null>(
      () =>
        new Promise((resolve) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept =
            ".leaf,.jsonl,.ndjson,.md,.markdown,.txt,.csv,.tsv,.json,text/plain,text/markdown,text/csv,application/json,application/x-ndjson";
          input.onchange = () => {
            const file = input.files?.[0];
            if (!file) {
              resolve(null);
              return;
            }
            file.text().then(
              (content) => resolve({ filename: file.name, content }),
              () => resolve(null),
            );
          };
          input.oncancel = () => resolve(null);
          input.click();
        }),
    ),
);
