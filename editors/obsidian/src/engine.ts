import type { Plugin } from "obsidian";
import {
  createInterleafSync,
  type Blame,
  type InterleafEngine,
  type MarkStyle,
  type XrefRel,
} from "../../../packages/interleaf/index.js";

/**
 * Replaced at build time by `editors/obsidian/build.mjs` with gzipped + base64-encoded
 * `packages/interleaf/interleaf_wasm.wasm` so 3-file Obsidian installs (`main.js`,
 * `manifest.json`, `styles.css`) work offline without a separate `.wasm` download.
 */
declare const __INTERLEAF_WASM_GZ_B64__: string;

export const MARK_STYLES: readonly MarkStyle[] = [
  "gold",
  "blue",
  "green",
  "pink",
  "purple",
  "orange",
  "underline",
];

export const XREF_RELS: readonly XrefRel[] = [
  "see",
  "parallel",
  "quotes",
  "alludes",
  "fulfills",
  "contrasts",
];

export type StudyDraft =
  | {
      readonly kind: "note";
      readonly ref: string;
      readonly text: string;
      readonly tags: readonly string[];
    }
  | {
      readonly kind: "mark";
      readonly ref: string;
      readonly style: MarkStyle;
      readonly quote?: string;
      readonly tr?: string;
      readonly tags: readonly string[];
    }
  | {
      readonly kind: "xref";
      readonly ref: string;
      readonly targetRef: string;
      readonly bidirectional: boolean;
      readonly rel: XrefRel;
    }
  | {
      readonly kind: "read";
      readonly ref: string;
      readonly date: string;
      readonly plan?: string;
    };

export interface ApplyDraftResult {
  readonly source: string;
  readonly added: boolean;
}

async function decodeEmbeddedWasmBytes(): Promise<ArrayBuffer> {
  const b64 = typeof __INTERLEAF_WASM_GZ_B64__ === "string" ? __INTERLEAF_WASM_GZ_B64__ : "";
  if (!b64) {
    throw new Error("Embedded Interleaf WASM payload is missing from this build.");
  }
  const bin = atob(b64);
  const gz = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    gz[i] = bin.charCodeAt(i);
  }
  if (typeof DecompressionStream !== "function") {
    throw new Error("DecompressionStream is unavailable; copy interleaf_wasm.wasm beside main.js.");
  }
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/**
 * Loads the single-source Rust/WASM engine asynchronously via `WebAssembly.instantiate`
 * so Chromium/Electron and mobile WebViews never hit synchronous main-thread WASM limits.
 * Prefers a local `interleaf_wasm.wasm` beside `main.js`, falling back to the embedded
 * gzipped payload for standard 3-file Obsidian installs.
 */
export async function loadSharedEngine(plugin: Plugin): Promise<InterleafEngine> {
  const dir = plugin.manifest.dir || `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
  const wasmPath = `${dir}/interleaf_wasm.wasm`;
  let raw: ArrayBuffer;
  try {
    raw = await plugin.app.vault.adapter.readBinary(wasmPath);
  } catch {
    raw = await decodeEmbeddedWasmBytes();
  }
  const { instance } = await WebAssembly.instantiate(raw, {});
  return createInterleafSync(instance);
}

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function normalizeActorSetting(engine: InterleafEngine, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "human:reader";
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const kind = trimmed.slice(0, colon).toLowerCase();
    const id = engine.applyMutation({ op: "sanitizeAuthorSlug", raw: trimmed.slice(colon + 1) });
    if (
      (kind === "human" || kind === "ai" || kind === "group" || kind === "source" || kind === "tool") &&
      id
    ) {
      return `${kind}:${id}`;
    }
  }
  const slug = engine.applyMutation({ op: "sanitizeAuthorSlug", raw: trimmed });
  return `human:${slug || "reader"}`;
}

/**
 * Renders author provenance per DESIGN.md & brand/voice.md:
 * human actors render as bare names (`dylan`), while AI actors keep explicit `ai:<model>`.
 */
export function displayActor(by: string | null | undefined): string {
  if (!by) return "";
  let inner = by;
  if (by.startsWith("human:")) inner = by.slice(6);
  else if (by.startsWith("source:")) inner = by.slice(7);
  else if (by.startsWith("group:")) inner = by.slice(6);
  else if (by.startsWith("tool:")) inner = by.slice(5);
  else return by;
  return inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2
    ? inner.slice(1, -1)
    : inner;
}

export function isAiProposed(blame: Blame | null | undefined): boolean {
  return Boolean(blame && blame.status === "proposed");
}

export function createNewLeafSource(
  engine: InterleafEngine,
  options: { title: string; actor: string; date?: string },
): string {
  const safeTitle = options.title.trim().replace(/\\/g, "\\\\").replace(/"/g, '\\"') || "Bible Study";
  const actor = engine.applyMutation({
    op: "formatActor",
    actor: normalizeActorSetting(engine, options.actor),
  });
  const date = options.date || todayIso();
  const raw = `title "${safeTitle}"\nv11n eng\nby ${actor}\ndate ${date}\n`;
  return engine.format(raw);
}

export function parseTagList(engine: InterleafEngine, raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const norm = engine.normalizeTag(trimmed);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function applyStudyDraft(
  engine: InterleafEngine,
  source: string,
  draft: StudyDraft,
  actorRaw: string,
  date = todayIso(),
): ApplyDraftResult {
  const parsedRef = engine.parseRef(draft.ref.trim());
  if (!parsedRef) {
    throw new Error(`Invalid Scripture reference: "${draft.ref}".`);
  }
  const canonRef = parsedRef.canonical;
  const actor = normalizeActorSetting(engine, actorRaw);

  if (draft.kind === "read") {
    const next = engine.applyMutation({
      op: "applyGuiRead",
      source,
      ref: canonRef,
      date: draft.date.trim() || date,
      plan: draft.plan?.trim() || null,
      actor,
    });
    return { source: next, added: next !== source };
  }

  if (draft.kind === "note") {
    const cleanText = draft.text.trim();
    if (!cleanText) {
      throw new Error("Note text cannot be empty.");
    }
    const rawResult = engine.applyMutation({
      op: "sendArtifactToLeaf",
      source,
      kind: "note",
      ref: canonRef,
      text: cleanText,
      tags: draft.tags,
      by: actor,
      date,
    });
    return JSON.parse(rawResult) as ApplyDraftResult;
  }

  if (draft.kind === "mark") {
    const quote = draft.quote?.trim() || null;
    const tr = draft.tr?.trim().toUpperCase() || null;
    const rawResult = engine.applyMutation({
      op: "sendArtifactToLeaf",
      source,
      kind: "mark",
      ref: canonRef,
      style: draft.style,
      quote,
      tr,
      tags: draft.tags,
      by: actor,
      date,
    });
    return JSON.parse(rawResult) as ApplyDraftResult;
  }

  const target = engine.parseRef(draft.targetRef.trim());
  if (!target) {
    throw new Error(`Invalid target reference: "${draft.targetRef}".`);
  }
  const rawResult = engine.applyMutation({
    op: "sendArtifactToLeaf",
    source,
    kind: "xref",
    ref: canonRef,
    to: target.canonical,
    bidirectional: draft.bidirectional,
    rel: draft.rel,
    by: actor,
    date,
  });
  return JSON.parse(rawResult) as ApplyDraftResult;
}

export function tryDiagnosticFix(
  engine: InterleafEngine,
  source: string,
  code: string,
  line: number,
  actor: string,
): string | null {
  try {
    const fixed = engine.applyMutation({
      op: "applyDiagnosticFix",
      source,
      code,
      line,
      defaultActor: actor,
      actor,
      date: todayIso(),
    });
    return fixed && fixed !== source ? fixed : null;
  } catch {
    return null;
  }
}

/**
 * Computes the next line's leading indentation and whether statement IntelliSense should open
 * immediately after pressing `Enter` at a collapsed caret — matching Web (`EditorNewline`)
 * and native iOS (`LeafSyntaxEditor`).
 */
export function computeSmartEnterIndent(
  lineBefore: string,
  lineAfter: string,
): { readonly indent: string; readonly openIntelliSense: boolean } {
  const baseIndent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
  const trimmedBefore = lineBefore.trim();
  const atEol = lineAfter.trim().length === 0;
  const opensRefBlock =
    atEol && baseIndent.length === 0 && trimmedBefore.startsWith("@") && trimmedBefore.length > 1;
  const opensRuleBlock =
    atEol &&
    baseIndent.length === 0 &&
    /^rule(?:\s|$)/.test(trimmedBefore) &&
    !trimmedBefore.includes("->");
  const opensChainBlock =
    atEol && baseIndent.length === 0 && /^chain(?:\s|$)/.test(trimmedBefore);
  const opensNoteBlock = atEol && /^note:(?:\s|$)/.test(trimmedBefore);
  const opensBody = opensRefBlock || opensRuleBlock || opensChainBlock || opensNoteBlock;
  return {
    indent: opensBody ? `${baseIndent}  ` : baseIndent,
    openIntelliSense: opensRefBlock || opensRuleBlock || opensChainBlock,
  };
}

/**
 * Returns true when `cursor` sits on an indented whitespace-only line (e.g. `  |` inside a
 * `@REF`, `rule`, or `chain` block where sibling statements can be recommended).
 */
export function isBlankIndentedLine(text: string, cursor: number): boolean {
  const c = Math.max(0, Math.min(cursor, text.length));
  const lineStart = c === 0 ? 0 : text.lastIndexOf("\n", c - 1) + 1;
  const lineEndRaw = text.indexOf("\n", c);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  return line.length > 0 && line.trim().length === 0 && c > lineStart;
}

/**
 * Returns true when `cursor` sits on a blank/whitespace-only line immediately beneath
 * an `@REF`, `rule`, or `chain` header whose block has no statements yet.
 */
export function isEmptyBlockBodyLine(text: string, cursor: number): boolean {
  const c = Math.max(0, Math.min(cursor, text.length));
  const lineStart = c === 0 ? 0 : text.lastIndexOf("\n", c - 1) + 1;
  if (lineStart === 0) return false;
  const lineEndRaw = text.indexOf("\n", c);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  if (text.slice(lineStart, lineEnd).trim().length > 0) return false;

  const prevEnd = lineStart - 1;
  const prevStart = prevEnd === 0 ? 0 : text.lastIndexOf("\n", prevEnd - 1) + 1;
  const prevTrimmed = text.slice(prevStart, prevEnd).trim();
  const isRefHeader = prevTrimmed.startsWith("@") && prevTrimmed.length > 1;
  const isRuleHeader = /^rule(?:\s|$)/.test(prevTrimmed) && !prevTrimmed.includes("->");
  const isChainHeader = /^chain(?:\s|$)/.test(prevTrimmed);
  if (!isRefHeader && !isRuleHeader && !isChainHeader) return false;

  let scan = lineEnd + 1;
  while (scan < text.length) {
    const nextEndRaw = text.indexOf("\n", scan);
    const nextEnd = nextEndRaw < 0 ? text.length : nextEndRaw;
    const nextLine = text.slice(scan, nextEnd);
    if (nextLine.trim().length > 0) {
      return !/^[ \t]/.test(nextLine);
    }
    scan = nextEnd + 1;
  }
  return true;
}
