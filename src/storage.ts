import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";

const STORAGE_KEY = "interleaf.workspace.v1";

export interface SavedWorkspace {
  readonly source: string;
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly theme: "paper" | "ink";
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

export const SaveWorkspace = Command.make(
  "SaveWorkspace",
  {
    args: {
      source: Schema.String,
      currentChapter: Schema.String,
      translation: Schema.Literals(["BSB", "KJV"]),
      viewV11n: Schema.Literals(["eng", "org"]),
      layout: Schema.Literals(["paragraph", "vbv"]),
      theme: Schema.Literals(["paper", "ink"]),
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

export const ImportLeafFile = Command.make(
  "ImportLeafFile",
  {},
  () =>
    Effect.promise<string | null>(
      () =>
        new Promise((resolve) => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = ".leaf,.txt,.md,text/plain";
          input.onchange = () => {
            const file = input.files?.[0];
            if (!file) {
              resolve(null);
              return;
            }
            file.text().then(
              (text) => resolve(text),
              () => resolve(null),
            );
          };
          input.oncancel = () => resolve(null);
          input.click();
        }),
    ),
);
