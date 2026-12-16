import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { buildGitBundle, type StudyCommitInput } from "./core/git-bundle";

const STORAGE_KEY = "interleaf.workspace.v1";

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
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(args));
      } catch {
        // Ignore private browsing / storage quota errors gracefully
      }
      return Component.noop;
    }),
);

export const ExportLeafFile = Command.make(
  "ExportLeafFile",
  { args: { filename: Schema.String, source: Schema.String } },
  ({ filename, source }) =>
    Effect.sync(() => {
      const blob = new Blob([source], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.endsWith(".leaf") ? filename : `${filename}.leaf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  ({ filename, authorName, commits, currentSource, currentLayers }) =>
    Effect.promise(async () => {
      const cleanAuthor = authorName.replace(/^human:/, "").trim() || "Interleaf User";
      const authorEmail = `${cleanAuthor.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "study"}@interleaf.local`;

      const toFiles = (src: string, layers: readonly SavedOverlayLayer[]) => [
        { path: "study.leaf", content: src },
        ...layers.map((l) => ({
          path: l.name.endsWith(".leaf") ? l.name : `${l.name}.leaf`,
          content: l.source,
        })),
      ];

      const list: StudyCommitInput[] = commits.map((c) => ({
        message: c.message,
        timestampSec: c.timestampSec,
        authorName: cleanAuthor,
        authorEmail,
        files: toFiles(c.source, c.layers),
      }));

      const last = commits[commits.length - 1];
      const layersKey = (ls: readonly SavedOverlayLayer[]) =>
        ls.map((l) => `${l.name}:${l.source}`).join("\0");
      if (!last || last.source !== currentSource || layersKey(last.layers) !== layersKey(currentLayers)) {
        list.push({
          message: last ? "Working snapshot" : "Initial study snapshot",
          timestampSec: Math.floor(Date.now() / 1000),
          authorName: cleanAuthor,
          authorEmail,
          files: toFiles(currentSource, currentLayers),
        });
      }

      const bundle = await buildGitBundle(list, "main");
      const copy = new Uint8Array(bundle.bytes.byteLength);
      copy.set(bundle.bytes);
      const blob = new Blob([copy], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.endsWith(".bundle") ? filename : `${filename}.bundle`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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

export const CopyToClipboard = Command.make(
  "CopyToClipboard",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.sync(() => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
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
          input.accept = ".leaf,.jsonl,.ndjson,.md,.markdown,.txt,.csv,.tsv,.json,text/plain,text/markdown,text/csv,application/json,application/x-ndjson";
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
