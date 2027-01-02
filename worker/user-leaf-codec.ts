/**
 * Pure, deterministic codec translating between canonical `.leaf` documents
 * (parsed & formatted by `interleaf_wasm.wasm`), structured mutations, thin
 * non-`.leaf` sidecar events (Proofs SRS + Schedule plan configs/prefs + custom
 * colors + unanchored inbox notes), and unified client snapshots.
 */

import type { ColdBackupStatus } from "./cold-backup";
import {
  applyStructuredOpsWasm,
  expandRefWasm,
  formatActorWasm,
  parseDocumentWasm,
  parseRefWasm,
  sanitizeAuthorSlugWasm,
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
      refs?: string[];
      ref?: string;
      style: string;
      quote?: string | null;
      date?: string | null;
      tr?: string | null;
      tags?: string[];
    }
  | {
      op: "mark.remove";
      refs?: string[];
      ref?: string;
    }
  | {
      op: "note.set";
      ref: string;
      text?: string;
      lines?: NoteLineInput[];
      tags?: string[];
      date?: string | null;
    }
  | {
      op: "note.remove";
      ref: string;
    }
  | {
      op: "read.set";
      refs?: string[];
      ref?: string;
      date?: string;
      plan?: string | null;
      tr?: string | null;
      done?: boolean;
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

const BUILTIN_COLOR_NAMES: Record<string, string> = {
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  pink: "Pink",
  purple: "Purple",
  orange: "Orange",
};

const COLOR_TAG_PREFIX = "#color-";

function leafStyleToRouteColor(style: string, tags: readonly string[]): string {
  const customTag = tags.find((t) => t.toLowerCase().startsWith(COLOR_TAG_PREFIX));
  if (customTag) return customTag.slice(COLOR_TAG_PREFIX.length);
  if (style === "gold" || style === "underline") return "yellow";
  if (style === "blue" || style === "green" || style === "pink" || style === "purple" || style === "orange") {
    return style;
  }
  return "yellow";
}

export function userActorFromName(name: string | null | undefined, userId?: string): string {
  const clean = sanitizeAuthorSlugWasm(name ?? "");
  const lower = clean.toLowerCase();
  if (clean && lower !== "personal" && lower !== "account") return `human:${clean}`;
  const idSlug = (userId ?? "")
    .replace(/^u_/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "")
    .toLowerCase()
    .slice(0, 12);
  return idSlug ? `human:${idSlug}` : "human:reader";
}

export function createInitialUserLeaf(name: string, actor: string, _isoDate?: string): string {
  const safeTitle = escapeLeafStr((name || "Personal").trim().slice(0, 80) || "Personal");
  const trimmedActor = (actor || "").trim();
  const formattedActor = trimmedActor ? formatActorWasm(trimmedActor) : "human:reader";
  const safeActor =
    /^(human|source|group):"(?:[^"\\]|\\.)+"$/.test(formattedActor) ||
    /^(human|source|ai|group|tool):[a-zA-Z0-9._-]{1,48}$/.test(formattedActor)
      ? formattedActor
      : "human:reader";
  return `title "${safeTitle}"\nv11n eng\nby ${safeActor}\n`;
}

function escapeLeafStr(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function isoDateToMs(dateStr: string | null | undefined, fallbackMs = 0): number {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return fallbackMs;
  const ms = Date.parse(`${dateStr}T12:00:00Z`);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

function expandVerseRangeRef(ref: string): string[] {
  const clean = ref.trim().toUpperCase();
  if (!clean) return [];
  if (clean.includes("-") || clean.includes("–")) {
    const expanded = expandRefWasm(clean);
    if (expanded.length > 0) return expanded;
  }
  return [clean];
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
 * Applies structured `.leaf` mutations onto `currentSource` via the single-source
 * line-preserving Rust WASM engine (`applyStructuredOps`), preserving `#` comments,
 * original `@REF` block order, `chain`/`rule` definitions, and `via`/`ai:*`/`source:*`
 * proposals without AST re-serialization.
 */
export function applyLeafMutations(
  currentSource: string,
  ops: readonly LeafMutationOp[],
  ctx: { actor: string; todayIso: string; parsedDoc?: WorkerParsedDoc },
): { source: string; changed: boolean; libraryName: string; error: string | null } {
  return applyStructuredOpsWasm(currentSource, ops, {
    actor: ctx.actor,
    todayIso: ctx.todayIso,
  });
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
function projectSidecarEvents(events: readonly SidecarEvent[]): ProjectedSidecar {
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
  parsedDoc?: WorkerParsedDoc;
}): UserLeafSnapshot {
  const parsed = input.parsedDoc ?? parseDocumentWasm(input.leafSource);
  const sidecar = projectSidecarEvents(input.sidecarEvents);
  const fallbackTs = isoDateToMs(parsed.header.date, Date.now());

  const highlightsByVerse = new Map<string, ProjectedHighlight>();
  const blocks: ProjectedNoteBlock[] = [];
  const reads: ProjectedReadTouch[] = [];
  const xrefs: Array<{ from: string; to: string; bidirectional: boolean; rel: string; by: string }> = [];

  let noteCounter = 0;
  for (const a of parsed.artifacts) {
    if (a.kind === "mark") {
      // Never project unverified AI/source/tool proposals as the user's own verified highlights
      const isPersonalVerified =
        a.blame.status !== "proposed" &&
        (a.blame.by.startsWith("human:") || Boolean(a.blame.verifiedBy));
      if (!isPersonalVerified) continue;
      const ts = isoDateToMs(a.blame.date, fallbackTs);
      const color = leafStyleToRouteColor(a.style, a.tags);
      const expanded = expandVerseRangeRef(a.ref);
      for (const verseRef of expanded) {
        const existing = highlightsByVerse.get(verseRef);
        // Preserve whole-verse highlight over a partial phrase mark on the same verse
        if (existing && existing.quote === null && a.quote !== null) continue;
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

export interface ExistingVerifiedMarkInfo {
  style: string;
  tags: string[];
  exact: boolean;
}

/**
 * Indexes all verified human marks in a parsed `.leaf` document by both exact ref
 * and expanded single-verse refs so `passage.saved` / `passage.removed` mutations
 * can avoid overwriting existing colored highlights while removing `#saved` bookmarks.
 */
export function indexVerifiedHumanMarks(
  doc: WorkerParsedDoc,
): Map<string, ExistingVerifiedMarkInfo> {
  const map = new Map<string, ExistingVerifiedMarkInfo>();
  for (const a of doc.artifacts) {
    if (a.kind !== "mark") continue;
    const isPersonalVerified =
      a.blame.status !== "proposed" &&
      (a.blame.by.startsWith("human:") || Boolean(a.blame.verifiedBy));
    if (!isPersonalVerified) continue;
    const exactRef = a.ref.trim().toUpperCase();
    if (!exactRef) continue;
    map.set(exactRef, { style: a.style, tags: [...a.tags], exact: true });
    for (const verseRef of expandVerseRangeRef(exactRef)) {
      if (verseRef === exactRef) continue;
      if (!map.has(verseRef)) {
        map.set(verseRef, { style: a.style, tags: [...a.tags], exact: false });
      }
    }
  }
  return map;
}

function isRefCoveredByMarks(
  ref: string,
  marks: ReadonlyMap<string, ExistingVerifiedMarkInfo>,
): boolean {
  const upper = ref.trim().toUpperCase();
  if (!upper) return false;
  if (marks.has(upper)) return true;
  const expanded = expandVerseRangeRef(upper);
  return expanded.length > 0 && expanded.every((v) => marks.has(v));
}

function isSavedBookmarkMark(
  ref: string,
  marks: ReadonlyMap<string, ExistingVerifiedMarkInfo>,
): boolean {
  const upper = ref.trim().toUpperCase();
  const hit = marks.get(upper);
  if (!hit || !hit.exact) return false;
  return hit.tags.some((t) => {
    const lower = t.toLowerCase();
    return lower === "#saved" || lower === "#bookmark";
  });
}

function extractPassageColor(data: Record<string, unknown>): string | null {
  if (typeof data.color === "string" && data.color.trim()) {
    return data.color.trim();
  }
  const apps =
    data.apps && typeof data.apps === "object" && !Array.isArray(data.apps)
      ? (data.apps as Record<string, unknown>)
      : null;
  const proofs =
    apps?.proofs && typeof apps.proofs === "object" && !Array.isArray(apps.proofs)
      ? (apps.proofs as Record<string, unknown>)
      : null;
  if (typeof proofs?.color === "string" && proofs.color.trim()) {
    return proofs.color.trim();
  }
  return null;
}

/**
 * Builds idempotent `mark.set` ops for any live `passage.saved` bookmarks currently
 * stored only in `sidecar_events` that are not yet represented in the user's `.leaf` file.
 */
export function buildSidecarPassagesBackfillOps(
  sidecarEvents: readonly SidecarEvent[],
  parsedDoc: WorkerParsedDoc,
): LeafMutationOp[] {
  const sidecar = projectSidecarEvents(sidecarEvents);
  if (sidecar.passages.length === 0) return [];
  const existingMarks = indexVerifiedHumanMarks(parsedDoc);
  const ops: LeafMutationOp[] = [];
  for (const p of sidecar.passages) {
    const ref = p.ref.trim().toUpperCase();
    if (!ref || isRefCoveredByMarks(ref, existingMarks)) continue;
    const style = extractPassageColor({ apps: p.apps }) ?? "underline";
    const ts = p.createdTs || p.updatedTs;
    const date = ts > 0 ? new Date(ts).toISOString().slice(0, 10) : null;
    ops.push({
      op: "mark.set",
      refs: [ref],
      style,
      tags: ["#saved"],
      date,
    });
  }
  return ops;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EXPANDED_CHAPTER_RE = /^([1-3]?[A-Z]{2,3}\.\d+)(?:\.\d+)?$/;

function expandParsedRefToReadRefs(raw: string): string[] {
  const parsed = parseRefWasm(raw);
  if (!parsed || !parsed.book || !parsed.canonical) return [];
  // Verse-slice readings (e.g. Psalm 119:1-8 -> PSA.119.1-8) stay at slice granularity
  if (parsed.verseStart != null) {
    return [parsed.canonical.toUpperCase()];
  }
  // Cross-book ranges or whole-book references: derive canonical chapters via WASM expansion
  const isCrossBook = /^[1-3]?[A-Z]{2,3}\.\d+-[1-3]?[A-Z]{2,3}\./.test(parsed.canonical);
  if (parsed.chapter == null || isCrossBook) {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const verseRef of expandRefWasm(parsed.canonical)) {
      const m = EXPANDED_CHAPTER_RE.exec(verseRef.toUpperCase());
      if (m && !seen.has(m[1]!)) {
        seen.add(m[1]!);
        out.push(m[1]!);
      }
    }
    return out;
  }
  const startCh = Math.max(1, parsed.chapter);
  const endCh = Math.max(startCh, parsed.endChapter ?? startCh);
  const out: string[] = [];
  for (let ch = startCh; ch <= endCh; ch += 1) {
    out.push(`${parsed.book.toUpperCase()}.${ch}`);
  }
  return out;
}

/**
 * Expands a human reading-plan string (e.g. `"Genesis 1-3; Matthew 1"`, `"1 Cor 13, 14"`,
 * `"Jude"`, `"Psalm 119:1-8"`) into canonical `.leaf` `read` refs using single-source
 * Rust WASM parsing. Non-Scripture labels like `"Rest Day"` return `[]`.
 */
export function expandScheduleReadingToLeafRefs(reading: string): string[] {
  const trimmed = reading.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  let lastBook: string | null = null;

  for (const rawPart of trimmed.split(/[;,]+/)) {
    let part = rawPart.trim();
    if (!part) continue;
    // Handle relative chapter continuation like "1 Cor 13, 14" or "Psalm 1, 2-3"
    if (/^\d/.test(part) && lastBook && !parseRefWasm(part)) {
      part = `${lastBook} ${part}`;
    }
    const parsed = parseRefWasm(part);
    if (!parsed || !parsed.book) continue;
    lastBook = parsed.book.toUpperCase();
    for (const ref of expandParsedRefToReadRefs(parsed.canonical)) {
      if (!seen.has(ref)) {
        seen.add(ref);
        out.push(ref);
      }
    }
  }
  return out;
}

function normalizeExplicitReadRefs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    for (const ref of expandParsedRefToReadRefs(item)) {
      if (!seen.has(ref)) {
        seen.add(ref);
        out.push(ref);
      }
    }
  }
  return out;
}

function isoDateToUtcDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(y!, m! - 1, d!) / 86_400_000);
}

function resolveSchedulePlanReadingForDate(
  plan: { readings: readonly unknown[] },
  isoDate: string,
  startDate?: string,
): string | null {
  if (!ISO_DATE_RE.test(isoDate) || !Array.isArray(plan.readings) || plan.readings.length === 0) {
    return null;
  }
  // Fixed-date readings match directly by ISO date
  for (const r of plan.readings) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const rec = r as Record<string, unknown>;
    if (typeof rec.date === "string" && rec.date === isoDate && typeof rec.reading === "string") {
      return rec.reading.trim() || null;
    }
  }
  // Relative day-number readings compute day offset from startDate (defaulting to Jan 1 of isoDate's year)
  const effectiveStart = startDate && ISO_DATE_RE.test(startDate) ? startDate : `${isoDate.slice(0, 4)}-01-01`;
  const dayNum = isoDateToUtcDay(isoDate) - isoDateToUtcDay(effectiveStart) + 1;
  if (dayNum < 1) return null;
  for (const r of plan.readings) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const rec = r as Record<string, unknown>;
    if (typeof rec.day === "number" && rec.day === dayNum && typeof rec.reading === "string") {
      return rec.reading.trim() || null;
    }
  }
  return null;
}

/**
 * Builds idempotent `read.set` ops for any historical completed custom-plan days
 * currently stored only in `sidecar_events` (`schedule.day.set`) that are not yet
 * represented as `read` entries in canonical `study.leaf`.
 */
export function buildSidecarScheduleReadsBackfillOps(
  sidecarEvents: readonly SidecarEvent[],
  parsedDoc: WorkerParsedDoc,
): LeafMutationOp[] {
  const { schedules } = projectSidecarEvents(sidecarEvents);
  const completedEntries = Object.entries(schedules.completedByPlan);
  if (completedEntries.length === 0 || schedules.plans.length === 0) return [];

  const planById = new Map(schedules.plans.map((p) => [p.id, p]));
  const existingReads = new Set<string>();
  for (const a of parsedDoc.artifacts) {
    if (a.kind !== "read") continue;
    const rawRef = a.ref.trim().toUpperCase();
    if (!rawRef || !a.date) continue;
    existingReads.add(`${a.date}|${rawRef}`);
    for (const expanded of expandParsedRefToReadRefs(rawRef)) {
      existingReads.add(`${a.date}|${expanded}`);
    }
  }

  const ops: LeafMutationOp[] = [];
  for (const [planId, dates] of completedEntries) {
    const plan = planById.get(planId);
    if (!plan) continue;
    for (const date of dates) {
      if (!ISO_DATE_RE.test(date)) continue;
      const reading = resolveSchedulePlanReadingForDate(plan, date, schedules.prefs.startDate);
      if (!reading) continue;
      const refs = expandScheduleReadingToLeafRefs(reading);
      const missing = refs.filter((ref) => !existingReads.has(`${date}|${ref}`));
      if (missing.length === 0) continue;
      for (const ref of missing) existingReads.add(`${date}|${ref}`);
      ops.push({
        op: "read.set",
        refs: missing,
        date,
        plan: plan.name,
        done: true,
      });
    }
  }
  return ops;
}

/**
 * Splits a batch of legacy `/v2/events` (e.g. from current iOS or Selah Vault `.jsonl`
 * import) into native `.leaf` mutations and thin sidecar events.
 */
export function partitionLegacyV2Events(
  events: readonly SidecarEvent[],
  opts: {
    existingMarks?: ReadonlyMap<string, ExistingVerifiedMarkInfo>;
    schedules?: ProjectedSidecar["schedules"];
  } = {},
): {
  leafOps: LeafMutationOp[];
  sidecarEvents: SidecarEvent[];
} {
  const leafOps: LeafMutationOp[] = [];
  const sidecarEvents: SidecarEvent[] = [];
  const existingMarks = opts.existingMarks ?? new Map<string, ExistingVerifiedMarkInfo>();
  const highlightedInBatch = new Set<string>();
  const passageUpdates = new Map<
    string,
    { saved: boolean; style: string; date: string }
  >();
  const planById = new Map<string, { name: string; readings: readonly unknown[] }>();
  for (const p of opts.schedules?.plans ?? []) {
    planById.set(p.id, { name: p.name, readings: p.readings });
  }
  let scheduleStartDate = opts.schedules?.prefs.startDate;

  // Group passage-anchored note.block.* updates by outlineId so they become clean `.leaf` notes
  const touchedOutlines = new Map<
    string,
    Map<string, { text: string; rank: string; parentId: string | null; bullet: boolean; deleted: boolean; ts: number }>
  >();

  for (const ev of events) {
    const d = ev.data ?? {};
    const isoDate = new Date(ev.ts || Date.now()).toISOString().slice(0, 10);

    if (ev.kind === "highlight.set" && ev.ref) {
      const upper = ev.ref.trim().toUpperCase();
      if (upper) {
        highlightedInBatch.add(upper);
        for (const v of expandVerseRangeRef(upper)) highlightedInBatch.add(v);
      }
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
    } else if ((ev.kind === "passage.saved" || ev.kind === "passage.removed") && ev.ref) {
      sidecarEvents.push(ev);
      const upper = ev.ref.trim().toUpperCase();
      if (upper) {
        passageUpdates.set(upper, {
          saved: ev.kind === "passage.saved",
          style: extractPassageColor(d) ?? "underline",
          date: isoDate,
        });
      }
    } else if (ev.kind === "schedule.plan.set") {
      sidecarEvents.push(ev);
      const id = typeof d.id === "string" ? d.id : "";
      const name = typeof d.name === "string" ? d.name.trim() : "";
      const readings = Array.isArray(d.readings) ? d.readings : [];
      if (id && name && readings.length > 0) {
        planById.set(id, { name, readings });
      }
    } else if (ev.kind === "schedule.prefs.set") {
      sidecarEvents.push(ev);
      if (typeof d.startDate === "string" && ISO_DATE_RE.test(d.startDate)) {
        scheduleStartDate = d.startDate;
      }
    } else if (ev.kind === "schedule.day.set") {
      sidecarEvents.push(ev);
      const planId = typeof d.planId === "string" ? d.planId : "";
      const date = typeof d.date === "string" ? d.date : "";
      const done = typeof d.done === "boolean" ? d.done : null;
      if (planId && ISO_DATE_RE.test(date) && done !== null) {
        const plan = planById.get(planId);
        let refs = normalizeExplicitReadRefs(d.refs);
        if (refs.length === 0 && plan) {
          const reading = resolveSchedulePlanReadingForDate(plan, date, scheduleStartDate);
          if (reading) refs = expandScheduleReadingToLeafRefs(reading);
        }
        if (refs.length > 0) {
          const planName =
            typeof d.planName === "string" && d.planName.trim()
              ? d.planName.trim()
              : (plan?.name ?? null);
          leafOps.push({
            op: "read.set",
            refs,
            date,
            plan: planName,
            done,
          });
        }
      }
    } else if (ev.kind === "schedule.progress.cleared") {
      sidecarEvents.push(ev);
      const planId = typeof d.planId === "string" ? d.planId : "";
      const planName =
        typeof d.planName === "string" && d.planName.trim()
          ? d.planName.trim()
          : (planById.get(planId)?.name ?? null);
      if (planName) {
        leafOps.push({ op: "read.clearPlan", plan: planName });
      }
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

  for (const [ref, state] of passageUpdates) {
    if (state.saved) {
      if (highlightedInBatch.has(ref) || isRefCoveredByMarks(ref, existingMarks)) continue;
      leafOps.push({
        op: "mark.set",
        refs: [ref],
        style: state.style,
        tags: ["#saved"],
        date: state.date,
      });
    } else if (isSavedBookmarkMark(ref, existingMarks)) {
      leafOps.push({
        op: "mark.remove",
        refs: [ref],
      });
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
