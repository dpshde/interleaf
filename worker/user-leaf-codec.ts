/**
 * Pure, deterministic codec translating between canonical `.leaf` documents
 * (parsed & formatted by `interleaf_wasm.wasm`), structured mutations, thin
 * non-`.leaf` sidecar events (Proofs SRS + Schedule plan configs/prefs + custom
 * colors + unanchored inbox notes), and unified client snapshots.
 */

import type { ColdBackupStatus } from "./cold-backup";
import {
  formatDocumentWasm,
  parseDocumentWasm,
  type WorkerArtifact,
  type WorkerBlame,
  type WorkerParsedDoc,
} from "./wasm";

export interface SidecarEvent {
  seq?: number;
  id: string;
  ts: number;
  app: string;
  kind: string;
  ref: string | null;
  tags: string[];
  data: Record<string, unknown>;
}

export interface NoteLineInput {
  text: string;
  depth?: number;
  bullet?: boolean;
}

export type LeafMutationOp =
  | {
      op: "mark.set";
      refs: string[];
      style: string;
      quote?: string | null;
      date?: string | null;
      tr?: string | null;
      tags?: string[];
    }
  | {
      op: "mark.remove";
      refs: string[];
    }
  | {
      op: "note.set";
      ref: string;
      lines: NoteLineInput[];
      tags?: string[];
      date?: string | null;
    }
  | {
      op: "note.remove";
      ref: string;
    }
  | {
      op: "read.set";
      refs: string[];
      date: string;
      plan?: string | null;
      tr?: string | null;
      done: boolean;
    }
  | {
      op: "read.clearPlan";
      plan: string;
    }
  | {
      op: "xref.add";
      from: string;
      to: string;
      bidirectional?: boolean;
      rel?: string;
    }
  | {
      op: "xref.remove";
      from: string;
      to: string;
    }
  | {
      op: "library.rename";
      name: string;
    };

export interface ProjectedReadTouch {
  ref: string;
  date: string;
  plan: string | null;
  tr: string | null;
  by: string;
}

export interface ProjectedHighlight {
  ref: string;
  color: string;
  style: string;
  quote: string | null;
  tags: string[];
  by: string;
  createdTs: number;
  updatedTs: number;
}

export interface ProjectedNoteBlock {
  id: string;
  ref: string | null;
  outlineId: string;
  parentId: string | null;
  rank: string;
  text: string;
  apps: Record<string, unknown>;
  createdTs: number;
  updatedTs: number;
}

export interface ProjectedSidecar {
  colors: Array<{ id: string; name: string; hex: string | null }>;
  passages: Array<{ ref: string; createdTs: number; updatedTs: number; apps: Record<string, unknown> }>;
  removedPassages: Array<{ ref: string; removedTs: number }>;
  inboxBlocks: ProjectedNoteBlock[];
  srs: {
    cards: Array<Record<string, unknown>>;
    dailyStats: Array<{ day: string; reviews: number; again: number; hard: number; good: number; easy: number; durationMs: number }>;
    diagnostic: Record<string, unknown> | null;
  };
  schedules: {
    plans: Array<{ id: string; name: string; description?: string; readings: unknown[]; createdTs: number; updatedTs: number }>;
    removedPlans: Array<{ id: string; removedTs: number }>;
    prefs: { activePlanId?: string | null; startDate?: string; hiddenBuiltInIds?: string[] };
    completedByPlan: Record<string, string[]>;
  };
}

export interface UserLeafSnapshot {
  seq: number;
  rev: number;
  library: { id: string; name: string };
  actor: string;
  leafSource: string;
  highlights: ProjectedHighlight[];
  colors: Array<{ id: string; name: string; hex: string | null }>;
  blocks: ProjectedNoteBlock[];
  reads: ProjectedReadTouch[];
  xrefs: Array<{ from: string; to: string; bidirectional: boolean; rel: string; by: string }>;
  passages: ProjectedSidecar["passages"];
  removedPassages: ProjectedSidecar["removedPassages"];
  srs: ProjectedSidecar["srs"];
  schedules: ProjectedSidecar["schedules"];
  coldBackup?: ColdBackupStatus;
}

const VALID_LEAF_STYLES = new Set([
  "gold",
  "blue",
  "green",
  "pink",
  "purple",
  "orange",
  "underline",
]);

const VALID_XREF_RELS = new Set([
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
  "see",
]);

const BUILTIN_COLOR_NAMES: Record<string, string> = {
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  pink: "Pink",
  purple: "Purple",
  orange: "Orange",
};

const COLOR_TAG_PREFIX = "#color-";

export function routeColorToLeafStyle(rawColor: string): { style: string; customTag: string | null } {
  const c = rawColor.trim().toLowerCase();
  if (c === "yellow" || c === "gold") return { style: "gold", customTag: null };
  if (VALID_LEAF_STYLES.has(c)) return { style: c, customTag: null };
  if (/^c-[a-z0-9_-]{1,40}$/i.test(c)) {
    return { style: "gold", customTag: `${COLOR_TAG_PREFIX}${c}` };
  }
  return { style: "gold", customTag: null };
}

export function leafStyleToRouteColor(style: string, tags: readonly string[]): string {
  const customTag = tags.find((t) => t.toLowerCase().startsWith(COLOR_TAG_PREFIX));
  if (customTag) return customTag.slice(COLOR_TAG_PREFIX.length);
  if (style === "gold" || style === "underline") return "yellow";
  if (style === "blue" || style === "green" || style === "pink" || style === "purple" || style === "orange") {
    return style;
  }
  return "yellow";
}

export function userActorFromName(name: string | null | undefined, userId?: string): string {
  const slug = (name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (slug && slug !== "personal" && slug !== "account") return `human:${slug}`;
  const idSlug = (userId ?? "")
    .replace(/^u_/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "")
    .toLowerCase()
    .slice(0, 12);
  return idSlug ? `human:${idSlug}` : "human:reader";
}

export function createInitialUserLeaf(name: string, actor: string, isoDate: string): string {
  const safeTitle = escapeLeafStr((name || "Personal").trim().slice(0, 80) || "Personal");
  const safeActor = /^(human|source|ai|group):[a-zA-Z0-9._-]{1,48}$/.test(actor)
    ? actor
    : "human:reader";
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate : new Date().toISOString().slice(0, 10);
  return `title "${safeTitle}"\nv11n eng\nby ${safeActor}\ndate ${safeDate}\n`;
}

function escapeLeafStr(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function normalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^a-zA-Z0-9/_:-]+/g, "");
  return cleaned ? `#${cleaned}` : null;
}

function isoDateToMs(dateStr: string | null | undefined, fallbackMs = 0): number {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return fallbackMs;
  const ms = Date.parse(`${dateStr}T12:00:00Z`);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

function expandSameChapterVerseRange(ref: string): string[] {
  const m = /^([1-3]?[A-Z]{2,3})\.(\d+)\.(\d+)-(\d+)$/.exec(ref.trim().toUpperCase());
  if (!m) return [ref.trim().toUpperCase()];
  const book = m[1]!;
  const ch = Number(m[2]);
  const v1 = Number(m[3]);
  const v2 = Number(m[4]);
  if (v2 < v1 || v2 - v1 > 176) return [ref.trim().toUpperCase()];
  const out: string[] = [];
  for (let v = v1; v <= v2; v++) out.push(`${book}.${ch}.${v}`);
  return out;
}

function isSingleVerseRef(ref: string): boolean {
  return /^[1-3]?[A-Z]{2,3}\.\d+\.\d+$/.test(ref);
}

/** Deterministic ASCII-sortable rank strings for flat/ordered outline rows. */
function rankForIndex(idx: number): string {
  return `r${String(idx + 1).padStart(5, "0")}`;
}

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function formatMetaBracket(
  blame: WorkerBlame,
  docBy: string,
  docDate: string | null,
  extra: string[] = [],
): string {
  const parts: string[] = [...extra];
  if (blame.by && blame.by !== docBy) parts.push(`by ${blame.by}`);
  if (blame.verifiedBy) {
    parts.push(
      blame.verifiedDate ? `verified ${blame.verifiedBy} ${blame.verifiedDate}` : `verified ${blame.verifiedBy}`,
    );
  }
  if (blame.date && blame.date !== docDate) {
    parts.push(`date ${blame.date}`);
  }
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

/**
 * Serializes a parsed/modified document back into canonical `.leaf` text and
 * runs `formatDocumentWasm` to guarantee spec conformance & idempotence.
 */
export function serializeParsedDocToLeaf(doc: {
  title: string | null;
  v11n: string;
  by: string;
  date: string | null;
  artifacts: WorkerArtifact[];
  chains: WorkerParsedDoc["chains"];
  rules: WorkerParsedDoc["rules"];
}): string {
  const lines: string[] = [];
  if (doc.title) lines.push(`title "${escapeLeafStr(doc.title)}"`);
  lines.push(`v11n ${doc.v11n || "eng"}`);
  lines.push(`by ${doc.by}`);
  if (doc.date) lines.push(`date ${doc.date}`);

  // Group passage artifacts by @REF preserving existing block order
  const byRef = new Map<string, WorkerArtifact[]>();
  for (const a of doc.artifacts) {
    if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
    const ref = a.kind === "xref" ? a.from : a.ref;
    const list = byRef.get(ref);
    if (list) list.push(a);
    else byRef.set(ref, [a]);
  }

  for (const [ref, items] of byRef) {
    lines.push("");
    lines.push(`@${ref}`);
    for (const a of items) {
      if (a.kind === "mark") {
        const quotePart = a.quote ? ` "${escapeLeafStr(a.quote)}"` : "";
        const sortedTags = [...a.tags].sort();
        const tagPart = sortedTags.length > 0 ? ` ${sortedTags.join(" ")}` : "";
        const extra = a.tr ? [`tr ${a.tr}`] : [];
        const meta = formatMetaBracket(a.blame, doc.by, doc.date, extra);
        lines.push(`  mark ${a.style}${quotePart}${tagPart}${meta}`);
      } else if (a.kind === "xref") {
        const arrow = a.bidirectional ? "<->" : "->";
        const extra = a.rel && a.rel !== "see" ? [`rel ${a.rel}`] : [];
        const meta = formatMetaBracket(a.blame, doc.by, doc.date, extra);
        lines.push(`  xref ${arrow} ${a.to}${meta}`);
      } else if (a.kind === "read") {
        const extra: string[] = [];
        if (a.plan) extra.push(`plan "${escapeLeafStr(a.plan)}"`);
        if (a.tr) extra.push(`tr ${a.tr}`);
        const meta = formatMetaBracket(
          { ...a.blame, date: null },
          doc.by,
          doc.date,
          extra,
        );
        lines.push(`  read ${a.date}${meta}`);
      } else if (a.kind === "note") {
        const sortedTags = [...a.tags].sort();
        const tagPart = sortedTags.length > 0 ? ` ${sortedTags.join(" ")}` : "";
        const meta = formatMetaBracket(a.blame, doc.by, doc.date);
        const textLines = a.text.replace(/\r\n/g, "\n").split("\n");
        const isSinglePlain =
          textLines.length === 1 &&
          !textLines[0]!.startsWith("- ") &&
          !textLines[0]!.startsWith("  ") &&
          textLines[0]!.length <= 160;
        if (isSinglePlain) {
          lines.push(`  note "${escapeLeafStr(textLines[0]!)}"${tagPart}${meta}`);
        } else {
          lines.push(`  note:${tagPart}${meta}`);
          for (const tl of textLines) {
            lines.push(tl.length === 0 ? "" : `    ${tl}`);
          }
        }
      }
    }
  }

  for (const c of doc.chains) {
    lines.push("");
    const extra = c.rel && c.rel !== "see" ? [`rel ${c.rel}`] : [];
    const meta = formatMetaBracket(c.blame, doc.by, doc.date, extra);
    lines.push(`chain "${escapeLeafStr(c.name)}"${meta}`);
    lines.push(`  ${c.refs.join(" -> ")}`);
  }

  for (const r of doc.rules) {
    lines.push("");
    const meta = formatMetaBracket(r.blame, doc.by, doc.date);
    lines.push(`rule "${escapeLeafStr(r.name)}"${meta}`);
    lines.push(`  where ${r.whereExpr}`);
    if (r.style) {
      const sortedRTags = [...(r.tags ?? [])].sort();
      const rTags = sortedRTags.length > 0 ? ` ${sortedRTags.join(" ")}` : "";
      lines.push(`  mark ${r.style}${rTags}`);
    }
    if (r.applyTags.length > 0) {
      lines.push(`  tag ${[...r.applyTags].sort().join(" ")}`);
    }
  }

  return formatDocumentWasm(`${lines.join("\n")}\n`);
}

function formatOutlineLinesToNoteText(lines: readonly NoteLineInput[]): string {
  const out: string[] = [];
  for (const row of lines) {
    const clean = row.text.replace(/\r?\n/g, " ").trim();
    if (!clean) continue;
    const depth = Math.max(0, Math.min(8, Math.trunc(row.depth ?? 0)));
    const indent = "  ".repeat(depth);
    const bullet = row.bullet !== false;
    out.push(bullet ? `${indent}- ${clean}` : `${indent}${clean}`);
  }
  return out.join("\n");
}

function parseNoteTextToOutlineBlocks(
  outlineId: string,
  text: string,
  ts: number,
  noteIndex: number,
): ProjectedNoteBlock[] {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ProjectedNoteBlock[] = [];
  const stack: Array<{ depth: number; id: string }> = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    if (!raw.trim()) continue;
    const leadingSpaces = raw.length - raw.trimStart().length;
    const depth = Math.floor(leadingSpaces / 2);
    const trimmed = raw.trimStart();
    const isBullet = /^[-*•]\s+/.test(trimmed);
    const content = isBullet ? trimmed.replace(/^[-*•]\s+/, "") : trimmed;
    const bullet = rawLines.length > 1 ? isBullet : isBullet;

    while (stack.length > 0 && stack[stack.length - 1]!.depth >= depth) {
      stack.pop();
    }
    const parentId = stack.length > 0 ? stack[stack.length - 1]!.id : null;
    const id = `leaf_${fnv1aHex(`${outlineId}|${noteIndex}|${i}|${content}`)}`;
    stack.push({ depth, id });

    blocks.push({
      id,
      ref: outlineId,
      outlineId,
      parentId,
      rank: rankForIndex(blocks.length),
      text: content,
      apps: bullet ? {} : { bullet: false },
      createdTs: ts,
      updatedTs: ts,
    });
  }
  return blocks;
}

/**
 * Applies structured `.leaf` mutations onto `currentSource` using Rust WASM
 * parsing & formatting. Preserves all other artifacts (`xref`, `chain`, `rule`,
 * AI/source provenance) untouched.
 */
export function applyLeafMutations(
  currentSource: string,
  ops: readonly LeafMutationOp[],
  ctx: { actor: string; todayIso: string },
): { source: string; changed: boolean; libraryName: string } {
  const parsed = parseDocumentWasm(currentSource);
  let title = parsed.header.title ?? "Personal";
  const v11n = parsed.header.v11n || "eng";
  const docBy = parsed.header.by || ctx.actor || "human:reader";
  const docDate = parsed.header.date || ctx.todayIso;
  let artifacts: WorkerArtifact[] = [...parsed.artifacts];
  const chains = [...parsed.chains];
  const rules = [...parsed.rules];

  const humanBlame = (date?: string | null): WorkerBlame => ({
    by: ctx.actor || docBy,
    status: "human",
    verifiedBy: null,
    date: date ?? ctx.todayIso,
  });

  for (const op of ops) {
    switch (op.op) {
      case "library.rename": {
        const next = op.name.trim().slice(0, 80);
        if (next) title = next;
        break;
      }
      case "mark.set": {
        const { style, customTag } = routeColorToLeafStyle(op.style);
        const tags: string[] = [];
        for (const t of op.tags ?? []) {
          const nt = normalizeTag(t);
          if (nt && !tags.includes(nt)) tags.push(nt);
        }
        if (customTag && !tags.includes(customTag)) tags.push(customTag);
        tags.sort();
        const quote = typeof op.quote === "string" && op.quote.trim() ? op.quote.trim() : null;
        const tr =
          typeof op.tr === "string" && /^[A-Z0-9_-]{2,12}$/i.test(op.tr.trim())
            ? op.tr.trim().toUpperCase()
            : null;
        const date =
          typeof op.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(op.date)
            ? op.date
            : ctx.todayIso;

        for (const rawRef of op.refs) {
          const ref = rawRef.trim().toUpperCase();
          if (!ref) continue;
          const existing = artifacts.find(
            (a) =>
              a.kind === "mark" &&
              a.ref === ref &&
              (a.quote ?? null) === quote &&
              a.blame.by.startsWith("human:"),
          );
          if (existing && existing.kind === "mark") {
            const existingTags = [...existing.tags].sort();
            const nextTags = op.tags !== undefined || customTag ? tags : existingTags;
            const sameTags =
              existingTags.length === nextTags.length &&
              existingTags.every((t, idx) => t === nextTags[idx]);
            if (existing.style === style && (existing.tr ?? null) === tr && sameTags) {
              continue;
            }
          }
          // Replace any prior human mark on this exact ref + quote
          const nextTags =
            op.tags !== undefined || customTag
              ? tags
              : existing && existing.kind === "mark"
                ? [...existing.tags].sort()
                : tags;
          artifacts = artifacts.filter(
            (a) =>
              !(
                a.kind === "mark" &&
                a.ref === ref &&
                (a.quote ?? null) === quote &&
                a.blame.by.startsWith("human:")
              ),
          );
          artifacts.push({
            kind: "mark",
            id: `mark:mut:${ref}`,
            ref,
            style,
            quote,
            tr,
            tags: nextTags,
            blame: humanBlame(date),
          });
        }
        break;
      }
      case "mark.remove": {
        const removeSet = new Set(
          op.refs.flatMap((r) => expandSameChapterVerseRange(r)),
        );
        const nextArtifacts: WorkerArtifact[] = [];
        for (const a of artifacts) {
          if (a.kind !== "mark" || !a.blame.by.startsWith("human:")) {
            nextArtifacts.push(a);
            continue;
          }
          if (removeSet.has(a.ref)) continue;
          const expanded = expandSameChapterVerseRange(a.ref);
          if (expanded.length > 1 && expanded.some((v) => removeSet.has(v))) {
            const remaining = expanded.filter((v) => !removeSet.has(v));
            for (const v of remaining) {
              nextArtifacts.push({ ...a, id: `mark:split:${v}`, ref: v });
            }
            continue;
          }
          nextArtifacts.push(a);
        }
        artifacts = nextArtifacts;
        break;
      }
      case "note.set": {
        const ref = op.ref.trim().toUpperCase();
        if (!ref) break;
        const text = formatOutlineLinesToNoteText(op.lines);
        const existingNotes = artifacts.filter(
          (a): a is Extract<WorkerArtifact, { kind: "note" }> =>
            a.kind === "note" && a.ref === ref && a.blame.by.startsWith("human:"),
        );
        if (text && existingNotes.length === 1) {
          const cur = existingNotes[0]!;
          const curText = cur.text.replace(/\r\n/g, "\n").trim();
          const curTags = [...cur.tags].sort();
          const reqTags: string[] = [];
          if (op.tags !== undefined) {
            for (const t of op.tags) {
              const nt = normalizeTag(t);
              if (nt && !reqTags.includes(nt)) reqTags.push(nt);
            }
            reqTags.sort();
          }
          const sameTags =
            op.tags === undefined ||
            (curTags.length === reqTags.length && curTags.every((t, idx) => t === reqTags[idx]));
          if (curText === text.trim() && sameTags) {
            break;
          }
        }
        // Remove existing human note(s) on this exact @REF
        artifacts = artifacts.filter(
          (a) => !(a.kind === "note" && a.ref === ref && a.blame.by.startsWith("human:")),
        );
        if (text) {
          const tags: string[] = [];
          if (op.tags !== undefined) {
            for (const t of op.tags) {
              const nt = normalizeTag(t);
              if (nt && !tags.includes(nt)) tags.push(nt);
            }
          } else if (existingNotes.length === 1) {
            tags.push(...existingNotes[0]!.tags);
          }
          tags.sort();
          artifacts.push({
            kind: "note",
            id: `note:mut:${ref}`,
            ref,
            text,
            tags,
            blame: humanBlame(op.date),
          });
        }
        break;
      }
      case "note.remove": {
        const ref = op.ref.trim().toUpperCase();
        artifacts = artifacts.filter(
          (a) => !(a.kind === "note" && a.ref === ref && a.blame.by.startsWith("human:")),
        );
        break;
      }
      case "read.set": {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(op.date) ? op.date : ctx.todayIso;
        const plan = typeof op.plan === "string" && op.plan.trim() ? op.plan.trim().slice(0, 120) : null;
        const tr =
          typeof op.tr === "string" && /^[A-Z0-9_-]{2,12}$/i.test(op.tr.trim())
            ? op.tr.trim().toUpperCase()
            : null;
        for (const rawRef of op.refs) {
          const ref = rawRef.trim().toUpperCase();
          if (!ref) continue;
          if (op.done) {
            const exists = artifacts.some(
              (a) =>
                a.kind === "read" &&
                a.ref === ref &&
                a.date === date &&
                (a.plan ?? null) === plan,
            );
            if (!exists) {
              artifacts.push({
                kind: "read",
                id: `read:mut:${ref}:${date}`,
                ref,
                date,
                plan,
                tr,
                blame: humanBlame(date),
              });
            }
          } else {
            artifacts = artifacts.filter(
              (a) =>
                !(
                  a.kind === "read" &&
                  a.ref === ref &&
                  (a.date === date || (plan !== null && a.plan === plan))
                ),
            );
          }
        }
        break;
      }
      case "read.clearPlan": {
        const plan = op.plan.trim();
        if (!plan) break;
        artifacts = artifacts.filter((a) => !(a.kind === "read" && a.plan === plan));
        break;
      }
      case "xref.add": {
        const from = op.from.trim().toUpperCase();
        const to = op.to.trim().toUpperCase();
        if (!from || !to) break;
        const bidirectional = Boolean(op.bidirectional);
        const rel = op.rel && VALID_XREF_RELS.has(op.rel) ? op.rel : "see";
        const dup = artifacts.some(
          (a) =>
            a.kind === "xref" &&
            a.from === from &&
            a.to === to &&
            a.bidirectional === bidirectional &&
            a.rel === rel,
        );
        if (!dup) {
          artifacts.push({
            kind: "xref",
            id: `xref:mut:${from}:${to}`,
            from,
            to,
            bidirectional,
            rel,
            blame: humanBlame(ctx.todayIso),
          });
        }
        break;
      }
      case "xref.remove": {
        const from = op.from.trim().toUpperCase();
        const to = op.to.trim().toUpperCase();
        artifacts = artifacts.filter(
          (a) => !(a.kind === "xref" && a.from === from && a.to === to && a.blame.by.startsWith("human:")),
        );
        break;
      }
    }
  }

  const nextSource = serializeParsedDocToLeaf({
    title,
    v11n,
    by: docBy,
    date: docDate,
    artifacts,
    chains,
    rules,
  });
  return {
    source: nextSource,
    changed: nextSource.trim() !== currentSource.trim(),
    libraryName: title,
  };
}

/** Deterministic `(ts, id)` LWW order comparator matching Selah Vault & ProofsCore. */
function cmpTsId(aTs: number, aId: string, bTs: number, bId: string): number {
  if (aTs !== bTs) return aTs > bTs ? 1 : -1;
  if (aId === bId) return 0;
  return aId > bId ? 1 : -1;
}

/**
 * Replays the thin SQLite `sidecar_events` log in deterministic `(ts, id)` order
 * to build the Proofs SRS, Schedule plan configs/prefs, custom colors, and
 * unanchored inbox notes state.
 */
export function projectSidecarEvents(events: readonly SidecarEvent[]): ProjectedSidecar {
  const ordered = [...events].sort((a, b) => cmpTsId(a.ts, a.id, b.ts, b.id));

  const colors = new Map<string, { id: string; name: string; hex: string | null; deleted: boolean }>();
  const passages = new Map<
    string,
    { ref: string; createdTs: number; updatedTs: number; apps: Record<string, unknown>; deleted: boolean; removedTs: number }
  >();
  const inboxBlocks = new Map<string, ProjectedNoteBlock & { deleted: boolean }>();
  const plans = new Map<
    string,
    { id: string; name: string; description?: string; readings: unknown[]; createdTs: number; updatedTs: number; deleted: boolean; removedTs: number }
  >();
  const prefs: { activePlanId?: string | null; startDate?: string; hiddenBuiltInIds?: string[] } = {};
  const completedByPlan = new Map<string, Map<string, boolean>>();

  // Proofs SRS replay
  const srsCards = new Map<
    string,
    {
      cardKey: string;
      ref: string | null;
      state: "active" | "suspended" | "dropped";
      addedTs: number;
      stateTs: number;
      lastResetTs: number | null;
      lastReviewTs: number | null;
      lastRating: number | null;
      lastRung: string | null;
      reviewCount: number;
      reviews: Array<{
        ts: number;
        rating: number;
        rung?: string;
        hints?: number;
        promptCard?: string;
        durationMs?: number;
      }>;
    }
  >();
  const dailyStats = new Map<
    string,
    { day: string; reviews: number; again: number; hard: number; good: number; easy: number; durationMs: number }
  >();
  let diagnostic: Record<string, unknown> | null = null;

  for (const ev of ordered) {
    const d = ev.data ?? {};
    switch (ev.kind) {
      case "color.set": {
        const id = typeof d.id === "string" ? d.id : "";
        if (!id) break;
        colors.set(id, {
          id,
          name: typeof d.name === "string" && d.name.trim() ? d.name.trim() : BUILTIN_COLOR_NAMES[id] ?? id,
          hex: typeof d.hex === "string" ? d.hex : null,
          deleted: false,
        });
        break;
      }
      case "color.removed": {
        const id = typeof d.id === "string" ? d.id : "";
        if (!id) break;
        const cur = colors.get(id);
        colors.set(id, { id, name: cur?.name ?? id, hex: null, deleted: true });
        break;
      }
      case "passage.saved": {
        if (!ev.ref) break;
        const cur = passages.get(ev.ref);
        passages.set(ev.ref, {
          ref: ev.ref,
          createdTs: cur && !cur.deleted ? Math.min(cur.createdTs, ev.ts) : ev.ts,
          updatedTs: ev.ts,
          apps: d.apps && typeof d.apps === "object" && !Array.isArray(d.apps) ? (d.apps as Record<string, unknown>) : {},
          deleted: false,
          removedTs: 0,
        });
        break;
      }
      case "passage.removed": {
        if (!ev.ref) break;
        const cur = passages.get(ev.ref);
        passages.set(ev.ref, {
          ref: ev.ref,
          createdTs: cur?.createdTs ?? ev.ts,
          updatedTs: ev.ts,
          apps: cur?.apps ?? {},
          deleted: true,
          removedTs: ev.ts,
        });
        break;
      }
      case "note.block.set": {
        const id = typeof d.id === "string" ? d.id : "";
        if (!id) break;
        const cur = inboxBlocks.get(id);
        inboxBlocks.set(id, {
          id,
          ref: ev.ref,
          outlineId: typeof d.outlineId === "string" ? d.outlineId : ev.ref ?? "inbox",
          parentId: typeof d.parentId === "string" ? d.parentId : null,
          rank: typeof d.rank === "string" ? d.rank : cur?.rank ?? "V",
          text: typeof d.text === "string" ? d.text : "",
          apps: d.apps && typeof d.apps === "object" && !Array.isArray(d.apps) ? (d.apps as Record<string, unknown>) : {},
          createdTs: cur ? Math.min(cur.createdTs, ev.ts) : ev.ts,
          updatedTs: ev.ts,
          deleted: false,
        });
        break;
      }
      case "note.block.deleted": {
        const id = typeof d.id === "string" ? d.id : "";
        if (!id) break;
        const cur = inboxBlocks.get(id);
        if (cur) inboxBlocks.set(id, { ...cur, deleted: true, updatedTs: ev.ts });
        break;
      }
      case "schedule.plan.set": {
        const id = typeof d.id === "string" ? d.id : "";
        const name = typeof d.name === "string" ? d.name.trim() : "";
        const readings = Array.isArray(d.readings) ? d.readings : [];
        if (!id || !name || readings.length === 0) break;
        const cur = plans.get(id);
        plans.set(id, {
          id,
          name,
          ...(typeof d.description === "string" && d.description.trim()
            ? { description: d.description.trim() }
            : {}),
          readings,
          createdTs: cur && !cur.deleted ? Math.min(cur.createdTs, ev.ts) : ev.ts,
          updatedTs: ev.ts,
          deleted: false,
          removedTs: 0,
        });
        break;
      }
      case "schedule.plan.removed": {
        const id = typeof d.id === "string" ? d.id : "";
        if (!id) break;
        const cur = plans.get(id);
        plans.set(id, {
          id,
          name: cur?.name ?? id,
          readings: cur?.readings ?? [],
          createdTs: cur?.createdTs ?? ev.ts,
          updatedTs: ev.ts,
          deleted: true,
          removedTs: ev.ts,
        });
        break;
      }
      case "schedule.prefs.set": {
        if (Object.hasOwn(d, "activePlanId")) {
          prefs.activePlanId = typeof d.activePlanId === "string" ? d.activePlanId : null;
        }
        if (typeof d.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.startDate)) {
          prefs.startDate = d.startDate;
        }
        if (Array.isArray(d.hiddenBuiltInIds)) {
          prefs.hiddenBuiltInIds = d.hiddenBuiltInIds.filter((x): x is string => typeof x === "string");
        }
        break;
      }
      case "schedule.day.set": {
        const planId = typeof d.planId === "string" ? d.planId : "";
        const date = typeof d.date === "string" ? d.date : "";
        if (!planId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof d.done !== "boolean") break;
        let map = completedByPlan.get(planId);
        if (!map) {
          map = new Map();
          completedByPlan.set(planId, map);
        }
        map.set(date, d.done);
        break;
      }
      case "schedule.progress.cleared": {
        const planId = typeof d.planId === "string" ? d.planId : "";
        if (planId) completedByPlan.delete(planId);
        break;
      }
      case "srs.card": {
        const cardKey = typeof d.cardKey === "string" ? d.cardKey : "";
        const action = typeof d.action === "string" ? d.action : "";
        if (!cardKey) break;
        const cur = srsCards.get(cardKey) ?? {
          cardKey,
          ref: ev.ref,
          state: "active" as const,
          addedTs: ev.ts,
          stateTs: ev.ts,
          lastResetTs: null,
          lastReviewTs: null,
          lastRating: null,
          lastRung: null,
          reviewCount: 0,
          reviews: [],
        };
        if (action === "add" || action === "resume") {
          cur.state = "active";
          cur.stateTs = ev.ts;
        } else if (action === "suspend") {
          cur.state = "suspended";
          cur.stateTs = ev.ts;
        } else if (action === "drop") {
          cur.state = "dropped";
          cur.stateTs = ev.ts;
        } else if (action === "reset") {
          cur.lastResetTs = ev.ts;
          cur.reviewCount = 0;
          cur.reviews = [];
          cur.lastReviewTs = null;
          cur.lastRating = null;
          cur.lastRung = null;
        }
        srsCards.set(cardKey, cur);
        break;
      }
      case "srs.reviewed": {
        const cardKey = typeof d.cardKey === "string" ? d.cardKey : "";
        const rating = Number(d.rating);
        if (!cardKey || ![1, 2, 3, 4].includes(rating)) break;
        const cur = srsCards.get(cardKey) ?? {
          cardKey,
          ref: ev.ref,
          state: "active" as const,
          addedTs: ev.ts,
          stateTs: ev.ts,
          lastResetTs: null,
          lastReviewTs: null,
          lastRating: null,
          lastRung: null,
          reviewCount: 0,
          reviews: [],
        };
        const rung = typeof d.rung === "string" ? d.rung : undefined;
        const hints = typeof d.hints === "number" ? d.hints : undefined;
        const promptCard = typeof d.promptCard === "string" ? d.promptCard : undefined;
        const durationMs = typeof d.durationMs === "number" ? d.durationMs : undefined;
        cur.reviewCount += 1;
        cur.lastReviewTs = ev.ts;
        cur.lastRating = rating;
        if (rung) cur.lastRung = rung;
        cur.reviews.push({ ts: ev.ts, rating, rung, hints, promptCard, durationMs });
        srsCards.set(cardKey, cur);

        const day = new Date(ev.ts).toISOString().slice(0, 10);
        const st = dailyStats.get(day) ?? {
          day,
          reviews: 0,
          again: 0,
          hard: 0,
          good: 0,
          easy: 0,
          durationMs: 0,
        };
        st.reviews += 1;
        if (rating === 1) st.again += 1;
        else if (rating === 2) st.hard += 1;
        else if (rating === 3) st.good += 1;
        else if (rating === 4) st.easy += 1;
        if (durationMs && durationMs > 0) st.durationMs += durationMs;
        dailyStats.set(day, st);
        break;
      }
      case "srs.diagnostic": {
        diagnostic = { ...d, ts: ev.ts };
        break;
      }
    }
  }

  const removedPassagesMap = new Map<string, number>();
  for (const p of passages.values()) {
    if (p.deleted) removedPassagesMap.set(p.ref, p.removedTs);
  }

  const cardsOut = [...srsCards.values()].map((c) => {
    const hashIdx = c.cardKey.indexOf("#");
    const passageRef = hashIdx > 0 ? c.cardKey.slice(0, hashIdx) : c.ref;
    const removedTs = passageRef ? removedPassagesMap.get(passageRef) : undefined;
    const pausedByPassage = removedTs !== undefined && c.stateTs <= removedTs;
    return { ...c, pausedByPassage };
  });

  const completedOut: Record<string, string[]> = {};
  for (const [planId, dayMap] of completedByPlan) {
    const doneDays = [...dayMap.entries()]
      .filter(([, done]) => done)
      .map(([d]) => d)
      .sort();
    if (doneDays.length > 0) completedOut[planId] = doneDays;
  }

  return {
    colors: [...colors.values()]
      .filter((c) => !c.deleted)
      .map(({ id, name, hex }) => ({ id, name, hex })),
    passages: [...passages.values()]
      .filter((p) => !p.deleted)
      .map(({ ref, createdTs, updatedTs, apps }) => ({ ref, createdTs, updatedTs, apps })),
    removedPassages: [...passages.values()]
      .filter((p) => p.deleted)
      .map(({ ref, removedTs }) => ({ ref, removedTs })),
    inboxBlocks: [...inboxBlocks.values()].filter((b) => !b.deleted).map(({ deleted: _d, ...rest }) => rest),
    srs: {
      cards: cardsOut,
      dailyStats: [...dailyStats.values()].sort((a, b) => a.day.localeCompare(b.day)),
      diagnostic,
    },
    schedules: {
      plans: [...plans.values()]
        .filter((p) => !p.deleted)
        .map(({ deleted: _d, removedTs: _r, ...rest }) => rest),
      removedPlans: [...plans.values()]
        .filter((p) => p.deleted)
        .map(({ id, removedTs }) => ({ id, removedTs })),
      prefs,
      completedByPlan: completedOut,
    },
  };
}

/**
 * Projects the user's canonical `.leaf` file + thin SQLite sidecar into one
 * unified snapshot consumed by route.bible Web, `/account`, `/vault`, `/schedule`,
 * `/proofs`, Byte-0 SSR, and legacy `/v2/bootstrap` (iOS transition).
 */
export function projectUserSnapshot(input: {
  userId: string;
  libraryName: string;
  actor: string;
  rev: number;
  leafSource: string;
  sidecarEvents: readonly SidecarEvent[];
}): UserLeafSnapshot {
  const parsed = parseDocumentWasm(input.leafSource);
  const sidecar = projectSidecarEvents(input.sidecarEvents);
  const fallbackTs = isoDateToMs(parsed.header.date, Date.now());

  const highlightsByVerse = new Map<string, ProjectedHighlight>();
  const blocks: ProjectedNoteBlock[] = [];
  const reads: ProjectedReadTouch[] = [];
  const xrefs: Array<{ from: string; to: string; bidirectional: boolean; rel: string; by: string }> = [];

  let noteCounter = 0;
  for (const a of parsed.artifacts) {
    if (a.kind === "mark") {
      const ts = isoDateToMs(a.blame.date, fallbackTs);
      const color = leafStyleToRouteColor(a.style, a.tags);
      const expanded = expandSameChapterVerseRange(a.ref);
      for (const verseRef of expanded) {
        if (!isSingleVerseRef(verseRef) && expanded.length === 1) {
          // Chapter/book mark still projects cleanly under its ref
        }
        highlightsByVerse.set(verseRef, {
          ref: verseRef,
          color,
          style: a.style,
          quote: a.quote,
          tags: [...a.tags],
          by: a.blame.by,
          createdTs: ts,
          updatedTs: ts,
        });
      }
    } else if (a.kind === "note") {
      const ts = isoDateToMs(a.blame.date, fallbackTs);
      const outlineBlocks = parseNoteTextToOutlineBlocks(a.ref, a.text, ts, noteCounter++);
      blocks.push(...outlineBlocks);
    } else if (a.kind === "read") {
      reads.push({
        ref: a.ref,
        date: a.date,
        plan: a.plan,
        tr: a.tr,
        by: a.blame.by,
      });
    } else if (a.kind === "xref" && !a.id.startsWith("chain:")) {
      xrefs.push({
        from: a.from,
        to: a.to,
        bidirectional: a.bidirectional,
        rel: a.rel,
        by: a.blame.by,
      });
    }
  }

  // Merge unanchored inbox blocks from thin sidecar
  blocks.push(...sidecar.inboxBlocks);

  const effectiveName = parsed.header.title?.trim() || input.libraryName || "Personal";
  return {
    seq: input.rev,
    rev: input.rev,
    library: { id: input.userId, name: effectiveName },
    actor: parsed.header.by || input.actor,
    leafSource: input.leafSource,
    highlights: [...highlightsByVerse.values()],
    colors: sidecar.colors,
    blocks,
    reads,
    xrefs,
    passages: sidecar.passages,
    removedPassages: sidecar.removedPassages,
    srs: sidecar.srs,
    schedules: sidecar.schedules,
  };
}

/**
 * Splits a batch of legacy `/v2/events` (e.g. from current iOS or Selah Vault `.jsonl`
 * import) into native `.leaf` mutations and thin sidecar events.
 */
export function partitionLegacyV2Events(events: readonly SidecarEvent[]): {
  leafOps: LeafMutationOp[];
  sidecarEvents: SidecarEvent[];
} {
  const leafOps: LeafMutationOp[] = [];
  const sidecarEvents: SidecarEvent[] = [];

  // Group passage-anchored note.block.* updates by outlineId so they become clean `.leaf` notes
  const touchedOutlines = new Map<
    string,
    Map<string, { text: string; rank: string; parentId: string | null; bullet: boolean; deleted: boolean; ts: number }>
  >();

  for (const ev of events) {
    const d = ev.data ?? {};
    const isoDate = new Date(ev.ts || Date.now()).toISOString().slice(0, 10);

    if (ev.kind === "highlight.set" && ev.ref) {
      leafOps.push({
        op: "mark.set",
        refs: [ev.ref],
        style: typeof d.color === "string" ? d.color : "yellow",
        quote: typeof d.quote === "string" ? d.quote : null,
        date: isoDate,
      });
    } else if (ev.kind === "highlight.removed" && ev.ref) {
      leafOps.push({
        op: "mark.remove",
        refs: [ev.ref],
      });
    } else if (ev.kind === "library.renamed" && typeof d.name === "string" && d.name.trim()) {
      leafOps.push({ op: "library.rename", name: d.name.trim() });
    } else if (
      (ev.kind === "note.block.set" || ev.kind === "note.block.deleted") &&
      ev.ref &&
      ev.ref !== "inbox"
    ) {
      const outlineId = typeof d.outlineId === "string" && d.outlineId !== "inbox" ? d.outlineId : ev.ref;
      const id = typeof d.id === "string" ? d.id : ev.id;
      let byId = touchedOutlines.get(outlineId);
      if (!byId) {
        byId = new Map();
        touchedOutlines.set(outlineId, byId);
      }
      if (ev.kind === "note.block.deleted") {
        byId.set(id, { text: "", rank: "V", parentId: null, bullet: true, deleted: true, ts: ev.ts });
      } else {
        const apps = d.apps && typeof d.apps === "object" ? (d.apps as Record<string, unknown>) : {};
        byId.set(id, {
          text: typeof d.text === "string" ? d.text : "",
          rank: typeof d.rank === "string" ? d.rank : "V",
          parentId: typeof d.parentId === "string" ? d.parentId : null,
          bullet: apps.bullet !== false,
          deleted: false,
          ts: ev.ts,
        });
      }
    } else {
      sidecarEvents.push(ev);
    }
  }

  for (const [outlineId, byId] of touchedOutlines) {
    const live = [...byId.entries()]
      .filter(([, v]) => !v.deleted && v.text.trim().length > 0)
      .sort((a, b) => (a[1].rank < b[1].rank ? -1 : a[1].rank > b[1].rank ? 1 : a[0].localeCompare(b[0])));
    if (live.length === 0) {
      leafOps.push({ op: "note.remove", ref: outlineId });
    } else {
      const idDepth = new Map<string, number>();
      const resolveDepth = (id: string, seen = new Set<string>()): number => {
        if (idDepth.has(id)) return idDepth.get(id)!;
        const item = byId.get(id);
        if (!item?.parentId || seen.has(id) || !byId.has(item.parentId)) {
          idDepth.set(id, 0);
          return 0;
        }
        seen.add(id);
        const depth = resolveDepth(item.parentId, seen) + 1;
        idDepth.set(id, depth);
        return depth;
      };
      const lines: NoteLineInput[] = live.map(([id, item]) => ({
        text: item.text,
        depth: resolveDepth(id),
        bullet: item.bullet,
      }));
      leafOps.push({ op: "note.set", ref: outlineId, lines });
    }
  }

  return { leafOps, sidecarEvents };
}
