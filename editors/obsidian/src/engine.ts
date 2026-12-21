import {
  createInterleafSync,
  type Blame,
  type InterleafEngine,
} from "../../../packages/interleaf/index.js";

/**
 * Injected at build time by `editors/obsidian/build.mjs` with gzipped + base64-encoded
 * `packages/interleaf/interleaf_wasm.wasm` for a single 3-file offline Obsidian install.
 */
declare const __INTERLEAF_WASM_GZ_B64__: string;

export const STRONGS_CODE_RE = /\b([GH]\d{1,5})\b/g;

export function strongsDefinitionUrl(code: string): string | null {
  const m = /^([GH])0*(\d{1,5})$/i.exec(code.trim());
  if (!m) return null;
  const lang = m[1].toUpperCase() === "G" ? "greek" : "hebrew";
  const num = Number.parseInt(m[2], 10);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `https://biblehub.com/${lang}/${num}.htm`;
}

export async function loadSharedEngine(): Promise<InterleafEngine> {
  const b64 = typeof __INTERLEAF_WASM_GZ_B64__ === "string" ? __INTERLEAF_WASM_GZ_B64__ : "";
  if (!b64) throw new Error("Embedded Interleaf WASM payload is missing from this build.");
  const bin = atob(b64);
  const gz = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
  if (typeof DecompressionStream !== "function") {
    throw new Error("DecompressionStream is unavailable in this Obsidian runtime.");
  }
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();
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
  return engine.format(`title "${safeTitle}"\nv11n eng\nby ${actor}\ndate ${date}\n`);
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
 * Computes the next line's leading indentation on `Enter` at a collapsed caret,
 * matching Web (`EditorNewline`) and native iOS (`LeafSyntaxEditor`).
 */
export function computeSmartEnterIndent(lineBefore: string, lineAfter: string): string {
  const baseIndent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
  if (lineAfter.trim().length > 0) return baseIndent;
  const trimmed = lineBefore.trim();
  const opensBody =
    (baseIndent.length === 0 && trimmed.startsWith("@") && trimmed.length > 1) ||
    (baseIndent.length === 0 && /^rule(?:\s|$)/.test(trimmed) && !trimmed.includes("->")) ||
    (baseIndent.length === 0 && /^chain(?:\s|$)/.test(trimmed)) ||
    /^note:(?:\s|$)/.test(trimmed);
  return opensBody ? `${baseIndent}  ` : baseIndent;
}
