/**
 * Proposal Triage Mode (`src/app/triage-modal.ts`).
 *
 * Calculator-floor review desk for unverified AI-proposed `.leaf` artifacts.
 * Derives its queue purely from the primary `.leaf` document (zero stored queue,
 * zero new `.leaf` syntax) and executes directly through the Rust/WASM `verifyLine`
 * and `deleteLines` mutations with a bounded in-session Undo stack.
 */

import { Command, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { formatActorDisplay } from "../core/actor-display";
import { expandRefToVerses, humanRefLabel, parseRef } from "../core/bible";
import { isUnverifiedAi } from "../core/omnibox-clauses";
import {
  type Blame,
  type ChainDef,
  deleteLinesFromSource,
  type MarkArtifact,
  type NoteArtifact,
  type ParsedDocument,
  parseDocument,
  type ReadArtifact,
  type RuleDef,
  verifyLineInSource,
  type XrefArtifact,
} from "../core/parser";
import { VERSE_BY_REF } from "../demo-provider";
import { findPhraseSpan } from "../core/wasm-bridge";
import { LoadStudyTools } from "../storage";
import { getStudyTools } from "../study-tools-loader";
import {
  activeHumanActor,
  type AppCmd,
  type AppHandlerMap,
  buildJumpToRefTransition,
  type DerivedWorkspace,
  getCachedScriptTokens,
  I,
  icon,
  loadBooksForChapters,
  type Model,
  Msg,
  renderNoteInlineSegments,
} from "./def";
import { commitSourceChange } from "./script-scope";

export type TriageMsgTag =
  | "OpenTriage"
  | "CloseTriage"
  | "TriageVerifyCurrent"
  | "TriageDismissCurrent"
  | "TriageSkipCurrent"
  | "TriagePrevSkipped"
  | "TriageUndo"
  | "TriageOpenPassage";

export type TriageItem =
  | {
      readonly kind: "note";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly note: NoteArtifact;
    }
  | {
      readonly kind: "mark";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly mark: MarkArtifact;
    }
  | {
      readonly kind: "xref";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly xref: XrefArtifact;
    }
  | {
      readonly kind: "read";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly read: ReadArtifact;
    }
  | {
      readonly kind: "chain";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly chain: ChainDef;
    }
  | {
      readonly kind: "rule";
      readonly key: string;
      readonly line: number;
      readonly endLine: number;
      readonly ref: string | null;
      readonly refLabel: string;
      readonly blame: Blame;
      readonly rule: RuleDef;
    };

const MAX_UNDO_STACK = 30;

function stableKey(parts: readonly string[]): string {
  return parts.join("|");
}

/** Collect every unverified AI proposal directly owned by the primary `.leaf` document. */
export function collectPrimaryProposals(doc: ParsedDocument): TriageItem[] {
  const out: TriageItem[] = [];
  const seenKeys = new Map<string, number>();

  const uniqueKey = (base: string): string => {
    const n = seenKeys.get(base) ?? 0;
    seenKeys.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  };

  for (const art of doc.artifacts) {
    if (!isUnverifiedAi(art.blame)) continue;
    if (art.kind === "xref" && art.id.startsWith("chain:")) continue;
    if (art.kind === "mark" && art.ruleName) continue;

    if (art.kind === "note") {
      out.push({
        kind: "note",
        key: uniqueKey(stableKey(["note", art.ref, art.blame.by, art.text.slice(0, 80)])),
        line: art.line,
        endLine: art.endLine,
        ref: art.ref,
        refLabel: humanRefLabel(art.ref),
        blame: art.blame,
        note: art,
      });
    } else if (art.kind === "mark") {
      out.push({
        kind: "mark",
        key: uniqueKey(stableKey(["mark", art.ref, art.style, art.quote ?? "", art.blame.by])),
        line: art.line,
        endLine: art.endLine,
        ref: art.ref,
        refLabel: humanRefLabel(art.ref),
        blame: art.blame,
        mark: art,
      });
    } else if (art.kind === "xref") {
      out.push({
        kind: "xref",
        key: uniqueKey(
          stableKey([
            "xref",
            art.from,
            art.bidirectional ? "<->" : "->",
            art.to,
            art.rel,
            art.blame.by,
          ]),
        ),
        line: art.line,
        endLine: art.endLine,
        ref: art.from,
        refLabel: humanRefLabel(art.from),
        blame: art.blame,
        xref: art,
      });
    } else if (art.kind === "read") {
      out.push({
        kind: "read",
        key: uniqueKey(stableKey(["read", art.ref, art.date, art.plan ?? "", art.blame.by])),
        line: art.line,
        endLine: art.endLine,
        ref: art.ref,
        refLabel: humanRefLabel(art.ref),
        blame: art.blame,
        read: art,
      });
    }
  }

  for (const chain of doc.chains) {
    if (!isUnverifiedAi(chain.blame)) continue;
    const firstRef = chain.refs[0] ?? "";
    out.push({
      kind: "chain",
      key: uniqueKey(stableKey(["chain", chain.name, chain.refs.join(","), chain.blame.by])),
      line: chain.line,
      endLine: chain.endLine,
      ref: firstRef,
      refLabel: chain.name || (firstRef ? humanRefLabel(firstRef) : "Chain"),
      blame: chain.blame,
      chain,
    });
  }

  for (const rule of doc.rules) {
    if (!isUnverifiedAi(rule.blame)) continue;
    out.push({
      kind: "rule",
      key: uniqueKey(stableKey(["rule", rule.name, rule.whereExpr, rule.blame.by])),
      line: rule.line,
      endLine: rule.endLine,
      ref: null,
      refLabel: rule.name || "Rule",
      blame: rule.blame,
      rule,
    });
  }

  out.sort((a, b) => a.line - b.line);
  return out;
}

/** Order proposals so unskipped items surface first and skipped items rotate cleanly to the back. */
export function orderTriageQueue(
  items: readonly TriageItem[],
  skippedKeys: readonly string[],
): TriageItem[] {
  if (skippedKeys.length === 0) return [...items];
  const skippedSet = new Set(skippedKeys);
  const byKey = new Map<string, TriageItem>();
  const unskipped: TriageItem[] = [];
  for (const item of items) {
    byKey.set(item.key, item);
    if (!skippedSet.has(item.key)) unskipped.push(item);
  }
  const deferred: TriageItem[] = [];
  for (const k of skippedKeys) {
    const item = byKey.get(k);
    if (item) deferred.push(item);
  }
  return [...unskipped, ...deferred];
}

function chapterOfRef(ref: string | null): string | null {
  if (!ref) return null;
  const p = parseRef(ref);
  if (!p || p.chapter === null) return null;
  return `${p.book}.${p.chapter}`;
}

function chaptersNeededForQueue(queue: readonly TriageItem[]): string[] {
  const chaps = new Set<string>();
  for (const item of queue.slice(0, 2)) {
    const c1 = chapterOfRef(item.ref);
    if (c1) chaps.add(c1);
    if (item.kind === "xref") {
      const c2 = chapterOfRef(item.xref.to);
      if (c2) chaps.add(c2);
    } else if (item.kind === "chain") {
      for (const r of item.chain.refs.slice(0, 3)) {
        const cr = chapterOfRef(r);
        if (cr) chaps.add(cr);
      }
    }
  }
  return Array.from(chaps);
}

function preloadCmdsForQueue(queue: readonly TriageItem[], translation: Model["translation"]): AppCmd[] {
  const cmds: AppCmd[] = [...loadBooksForChapters(chaptersNeededForQueue(queue), translation)];
  if (!getStudyTools()) {
    cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
  }
  return cmds;
}

function resetTriageSessionPatch() {
  return {
    triageSkippedKeys: [] as string[],
    triageUndoStack: [] as Model["triageUndoStack"],
    triageVerifiedCount: 0,
    triageDismissedCount: 0,
    triageNotice: null as string | null,
  };
}

export const triageHandlers: AppHandlerMap<TriageMsgTag> = {
  OpenTriage: ($) => {
    const primaryDoc = parseDocument($.model.source);
    const queue = collectPrimaryProposals(primaryDoc);
    const step = $.evolve({
      openPanel: "triage" as const,
      pillHidden: false,
      chapterPickerBook: null,
      recordingShortcutId: null,
      filterPickerOpen: false,
      filterSearch: "",
      ...resetTriageSessionPatch(),
    });
    const cmds = preloadCmdsForQueue(queue, $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },

  CloseTriage: ($) =>
    $.evolve({
      openPanel: $.model.openPanel === "triage" ? ("none" as const) : $.model.openPanel,
      ...resetTriageSessionPatch(),
    }),

  TriageVerifyCurrent: ($) => {
    const primaryDoc = parseDocument($.model.source);
    const queue = orderTriageQueue(collectPrimaryProposals(primaryDoc), $.model.triageSkippedKeys);
    const current = queue[0];
    if (!current) return $.model;

    const actor = activeHumanActor($.model);
    const nextSource = verifyLineInSource($.model.source, current.line, actor);
    if (nextSource === $.model.source) return $.model;

    const nextSkipped = $.model.triageSkippedKeys.filter((k) => k !== current.key);
    const nextUndo = [
      ...$.model.triageUndoStack,
      { source: $.model.source, action: "verified" as const, refLabel: current.refLabel },
    ].slice(-MAX_UNDO_STACK);
    const nextQueue = orderTriageQueue(collectPrimaryProposals(parseDocument(nextSource)), nextSkipped);

    return commitSourceChange(
      $,
      {
        source: nextSource,
        presetId: "saved",
        triageSkippedKeys: nextSkipped,
        triageUndoStack: nextUndo,
        triageVerifiedCount: $.model.triageVerifiedCount + 1,
        triageNotice: `Verified ${current.refLabel} as ${formatActorDisplay(actor)}`,
      },
      {
        commitSummary: `Verify AI proposal (${current.refLabel})`,
        extraCmds: preloadCmdsForQueue(nextQueue, $.model.translation),
      },
    );
  },

  TriageDismissCurrent: ($) => {
    const primaryDoc = parseDocument($.model.source);
    const queue = orderTriageQueue(collectPrimaryProposals(primaryDoc), $.model.triageSkippedKeys);
    const current = queue[0];
    if (!current) return $.model;

    const nextSource = deleteLinesFromSource($.model.source, current.line, current.endLine);
    if (nextSource === $.model.source) return $.model;

    const nextSkipped = $.model.triageSkippedKeys.filter((k) => k !== current.key);
    const nextUndo = [
      ...$.model.triageUndoStack,
      { source: $.model.source, action: "dismissed" as const, refLabel: current.refLabel },
    ].slice(-MAX_UNDO_STACK);
    const nextQueue = orderTriageQueue(collectPrimaryProposals(parseDocument(nextSource)), nextSkipped);

    return commitSourceChange(
      $,
      {
        source: nextSource,
        presetId: "saved",
        triageSkippedKeys: nextSkipped,
        triageUndoStack: nextUndo,
        triageDismissedCount: $.model.triageDismissedCount + 1,
        triageNotice: `Dismissed ${current.refLabel}`,
      },
      {
        commitSummary: `Dismiss AI proposal (${current.refLabel})`,
        extraCmds: preloadCmdsForQueue(nextQueue, $.model.translation),
      },
    );
  },

  TriageSkipCurrent: ($) => {
    const primaryDoc = parseDocument($.model.source);
    const queue = orderTriageQueue(collectPrimaryProposals(primaryDoc), $.model.triageSkippedKeys);
    const current = queue[0];
    if (!current) return $.model;
    if (queue.length <= 1) {
      return $.evolve({ triageNotice: "Last remaining proposal" });
    }
    const nextSkipped = [...$.model.triageSkippedKeys.filter((k) => k !== current.key), current.key];
    const nextQueue = orderTriageQueue(queue, nextSkipped);
    const step = $.evolve({
      triageSkippedKeys: nextSkipped,
      triageNotice: `Deferred ${current.refLabel}`,
    });
    const cmds = preloadCmdsForQueue(nextQueue, $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },

  TriagePrevSkipped: ($) => {
    if ($.model.triageSkippedKeys.length === 0) return $.model;
    const primaryDoc = parseDocument($.model.source);
    const items = collectPrimaryProposals(primaryDoc);
    const validKeys = new Set(items.map((it) => it.key));
    const pruned = $.model.triageSkippedKeys.filter((k) => validKeys.has(k));
    if (pruned.length === 0) return $.evolve({ triageSkippedKeys: [] });
    const nextSkipped = pruned.slice(0, -1);
    const restoredKey = pruned[pruned.length - 1];
    const restored = items.find((it) => it.key === restoredKey);
    const nextQueue = orderTriageQueue(items, nextSkipped);
    const step = $.evolve({
      triageSkippedKeys: nextSkipped,
      triageNotice: restored ? `Returned to ${restored.refLabel}` : null,
    });
    const cmds = preloadCmdsForQueue(nextQueue, $.model.translation);
    return cmds.length > 0 ? step.run(...cmds) : step;
  },

  TriageUndo: ($) => {
    if ($.model.triageUndoStack.length === 0) return $.model;
    const entry = $.model.triageUndoStack[$.model.triageUndoStack.length - 1]!;
    const nextUndo = $.model.triageUndoStack.slice(0, -1);
    const nextVerified =
      entry.action === "verified" ? Math.max(0, $.model.triageVerifiedCount - 1) : $.model.triageVerifiedCount;
    const nextDismissed =
      entry.action === "dismissed" ? Math.max(0, $.model.triageDismissedCount - 1) : $.model.triageDismissedCount;

    return commitSourceChange(
      $,
      {
        source: entry.source,
        presetId: "saved",
        triageUndoStack: nextUndo,
        triageVerifiedCount: nextVerified,
        triageDismissedCount: nextDismissed,
        triageNotice: `Undid ${entry.action === "verified" ? "verify" : "dismiss"} on ${entry.refLabel}`,
      },
      {
        commitSummary: `Undo triage (${entry.refLabel})`,
      },
    );
  },

  TriageOpenPassage: ($) => {
    const primaryDoc = parseDocument($.model.source);
    const queue = orderTriageQueue(collectPrimaryProposals(primaryDoc), $.model.triageSkippedKeys);
    const current = queue[0];
    if (!current || !current.ref) {
      return $.evolve({ openPanel: "none" as const, ...resetTriageSessionPatch() });
    }
    const tr = buildJumpToRefTransition($.model, current.ref);
    if (!tr) {
      return $.evolve({ openPanel: "none" as const, ...resetTriageSessionPatch() });
    }
    return $.evolve({
      ...tr.patch,
      ...resetTriageSessionPatch(),
    }).run(...tr.cmds);
  },
};

// =====================================================================
// RENDERING HELPERS
// =====================================================================

function renderScriptureWithQuote(
  h: Html.H<Msg>,
  text: string,
  quote: string | null,
  style: string | null,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  if (!quote) return [h.text(text)];
  const sp = findPhraseSpan(text, quote);
  if (!sp) return [h.text(text)];
  const before = text.slice(0, sp.start);
  const match = text.slice(sp.start, sp.end);
  const after = text.slice(sp.end);
  const cls = style ? `hl-${style}` : "hl-gold";
  return [
    ...(before ? [h.text(before)] : []),
    h.mark.key(`${keyPrefix}:q`).class("triage-quote-hl", cls).children(match),
    ...(after ? [h.text(after)] : []),
  ];
}

function renderVerseExcerpt(
  h: Html.H<Msg>,
  ref: string,
  translation: Model["translation"],
  quote: string | null = null,
  style: string | null = null,
  keyPrefix = "v",
) {
  const verses = expandRefToVerses(ref).slice(0, 3);
  const loaded = verses
    .map((vRef) => ({ vRef, entry: VERSE_BY_REF.get(vRef) }))
    .filter((row): row is { vRef: string; entry: NonNullable<typeof row.entry> } => row.entry != null);

  if (loaded.length === 0) {
    return h.div.class("triage-verse-loading").children(
      h.span.class("triage-verse-ref").children(humanRefLabel(ref)),
      h.span.class("triage-verse-muted").children("Loading passage text…"),
    );
  }

  return h.div.class("triage-scripture").children(
    h.div.class("triage-scripture-head").children(
      h.span.class("triage-verse-ref").children(humanRefLabel(ref)),
      h.span.class("triage-tr-pill").children(translation),
    ),
    h.p.class("triage-verse-text").children(
      ...loaded.flatMap((row, idx) => {
        const text = row.entry.text[translation] ?? row.entry.text.BSB;
        const vNum = row.entry.verse;
        return [
          ...(idx > 0 ? [h.text(" ")] : []),
          h.sup.key(`${keyPrefix}:n:${row.vRef}`).class("triage-vnum").children(String(vNum)),
          ...renderScriptureWithQuote(h, text, quote, style, `${keyPrefix}:${row.vRef}`),
        ];
      }),
    ),
  );
}

function renderRawLeafSnippet(h: Html.H<Msg>, source: string, startLine: number, endLine: number) {
  const rawLines = source.split("\n");
  const allTokens = getCachedScriptTokens(source, getStudyTools());
  const startIdx = Math.max(0, startLine - 1);
  const endIdx = Math.min(rawLines.length - 1, Math.max(startIdx, endLine - 1));

  // Include enclosing `@REF` header line above indented statements for instant plain-text context
  let anchorIdx = -1;
  if (startIdx > 0 && /^\s+/.test(rawLines[startIdx] ?? "")) {
    for (let i = startIdx - 1; i >= 0; i--) {
      if ((rawLines[i] ?? "").trim().startsWith("@")) {
        anchorIdx = i;
        break;
      }
      if ((rawLines[i] ?? "").trim().length > 0 && !/^\s+/.test(rawLines[i] ?? "")) break;
    }
  }

  const picked: Array<{ readonly idx: number; readonly isFocus: boolean }> = [];
  if (anchorIdx !== -1 && anchorIdx < startIdx) {
    picked.push({ idx: anchorIdx, isFocus: false });
  }
  for (let i = startIdx; i <= endIdx && picked.length < 10; i++) {
    picked.push({ idx: i, isFocus: true });
  }

  return h.div.class("triage-raw-pane").children(
    h.pre.class("triage-raw-code").children(
      ...picked.map(({ idx, isFocus }, i) => {
        const toks = allTokens[idx] ?? [];
        const lineText = rawLines[idx] ?? "";
        return h.div
          .key(`tr-raw:${idx}:${i}`)
          .class("triage-raw-line", isFocus && "is-focus")
          .children(
            h.span.class("triage-raw-ln").children(String(idx + 1)),
            h.span.class("triage-raw-src").children(
              ...(toks.length > 0
                ? toks.map((tok, ti) =>
                    tok.kind === "plain"
                      ? h.text(tok.text)
                      : h.span.key(`tr-t:${idx}:${ti}`).class(`tok-${tok.kind}`).children(tok.text),
                  )
                : [h.text(lineText || " ")]),
            ),
          );
      }),
    ),
  );
}

function renderArtifactBody(h: Html.H<Msg>, item: TriageItem, translation: Model["translation"]) {
  if (item.kind === "note") {
    const lines = item.note.outlineLines && item.note.outlineLines.length > 0
      ? item.note.outlineLines
      : item.note.text.split("\n").filter((l) => l.trim().length > 0);
    return h.div.class("triage-artifact-body").children(
      h.div.class("triage-note-prose").children(
        ...lines.map((ln, idx) =>
          h.p
            .key(`tn:${item.key}:${idx}`)
            .class("triage-note-p")
            .children(...renderNoteInlineSegments(h, ln, `tn:${item.key}:${idx}`)),
        ),
      ),
      item.note.tags.length > 0
        ? h.div.class("triage-tags").children(
            ...item.note.tags.map((t) =>
              h.span.key(`tt:${t}`).class("triage-tag").children(t),
            ),
          )
        : null,
    );
  }

  if (item.kind === "mark") {
    const isStyleless = item.mark.style === "none";
    return h.div.class("triage-artifact-body").children(
      h.div.class("triage-mark-row").children(
        !isStyleless
          ? h.span.class("triage-mark-swatch", `sw-${item.mark.style}`).attr("aria-hidden", "true")
          : null,
        h.span.class("triage-mark-desc").children(
          item.mark.quote ? `“${item.mark.quote}”` : isStyleless ? "Passage tag" : item.mark.style,
        ),
      ),
      item.mark.tags.length > 0
        ? h.div.class("triage-tags").children(
            ...item.mark.tags.map((t) =>
              h.span.key(`tt:${t}`).class("triage-tag").children(t),
            ),
          )
        : null,
    );
  }

  if (item.kind === "xref") {
    const targetVerses = expandRefToVerses(item.xref.to).slice(0, 2);
    const targetLoaded = targetVerses
      .map((r) => VERSE_BY_REF.get(r))
      .filter((v): v is NonNullable<typeof v> => v != null);
    return h.div.class("triage-artifact-body").children(
      h.div.class("triage-xref-line").children(
        h.span.class("triage-xref-arrow").children(
          icon(h, item.xref.bidirectional ? I.arrowsLeftRight : I.arrow, 13),
        ),
        h.span.class("triage-xref-ref").children(humanRefLabel(item.xref.to)),
        h.span.class("triage-xref-rel").children(item.xref.rel),
      ),
      targetLoaded.length > 0
        ? h.p.class("triage-xref-preview").children(
            ...targetLoaded.flatMap((v, idx) => [
              ...(idx > 0 ? [h.text(" ")] : []),
              h.sup.key(`txv:${v.ref}`).class("triage-vnum").children(String(v.verse)),
              h.text(v.text[translation] ?? v.text.BSB),
            ]),
          )
        : null,
    );
  }

  if (item.kind === "read") {
    return h.div.class("triage-artifact-body").children(
      h.div.class("triage-read-line").children(
        icon(h, I.book, 13),
        h.span.class("triage-mono-val").children(item.read.date),
        item.read.plan ? h.span.class("triage-meta-chip").children(item.read.plan) : null,
        item.read.tr ? h.span.class("triage-meta-chip").children(item.read.tr) : null,
      ),
    );
  }

  if (item.kind === "chain") {
    return h.div.class("triage-artifact-body").children(
      h.div.class("triage-chain-title").children(item.chain.name),
      h.div.class("triage-chain-stops").children(
        ...item.chain.refs.flatMap((r, i) => [
          ...(i > 0
            ? [h.span.key(`tca:${i}`).class("triage-xref-arrow").children(icon(h, I.arrow, 11))]
            : []),
          h.span.key(`tcs:${i}:${r}`).class("triage-chain-stop").children(humanRefLabel(r)),
        ]),
      ),
    );
  }

  // rule
  return h.div.class("triage-artifact-body").children(
    h.div.class("triage-chain-title").children(item.rule.name),
    h.div.class("triage-rule-where").children(`where ${item.rule.whereExpr}`),
    h.div.class("triage-tags").children(
      item.rule.style
        ? h.span.class("triage-meta-chip").children(`mark ${item.rule.style}`)
        : null,
      ...item.rule.applyTags.map((t) => h.span.key(`trt:${t}`).class("triage-tag").children(t)),
    ),
  );
}

export function renderTriageModal(h: Html.H<Msg>, model: Model, ws: DerivedWorkspace) {
  if (model.openPanel !== "triage") return null;

  const allProposals = collectPrimaryProposals(ws.primaryDoc);
  const queue = orderTriageQueue(allProposals, model.triageSkippedKeys);
  const current = queue[0] ?? null;
  const remaining = queue.length;
  const doneCount = model.triageVerifiedCount + model.triageDismissedCount;
  const sessionTotal = doneCount + remaining;
  const pct = sessionTotal > 0 ? Math.round((doneCount / sessionTotal) * 100) : 100;
  const verifierName = formatActorDisplay(activeHumanActor(model));
  const canUndo = model.triageUndoStack.length > 0;
  const canGoPrev = model.triageSkippedKeys.some((k) => allProposals.some((p) => p.key === k));

  return h.div
    .class("triage-backdrop")
    .on("mousedown", Msg.CloseTriage())
    .children(
      h.div
        .class("triage-modal")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", "Triage AI proposals")
        .on("mousedown", Msg.Noop())
        .children(
          // Single quiet header row: provenance + count on left, icon controls on right
          h.div.class("triage-head").children(
            h.div.class("triage-head-left").children(
              current
                ? h.span.class("blame-pill is-ai").children(
                    icon(h, I.listChecks, 11),
                    h.span.children(formatActorDisplay(current.blame.by, { compactAi: true })),
                    current.blame.via
                      ? h.span.children(`via ${formatActorDisplay(current.blame.via, { compactAi: true })}`)
                      : null,
                  )
                : h.span.class("triage-kicker").children(icon(h, I.listChecks, 12)),
              remaining > 0
                ? h.span.class("triage-counter").children(`${doneCount + 1} / ${sessionTotal}`)
                : h.span.class("triage-counter").children(`${doneCount} / ${sessionTotal}`),
              current?.blame.date
                ? h.span.class("triage-date-label").children(current.blame.date)
                : null,
            ),
            h.div.class("triage-head-actions").children(
              canUndo
                ? h.button
                    .class("triage-icon-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Undo last triage action")
                    .attr("title", "Undo (Z)")
                    .on("click", Msg.TriageUndo())
                    .children(icon(h, I.history, 15))
                : null,
              current?.ref
                ? h.button
                    .class("triage-icon-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Open passage in reader")
                    .attr("title", "Open passage (O)")
                    .on("click", Msg.TriageOpenPassage())
                    .children(icon(h, I.arrowUpRight, 15))
                : null,
              h.button
                .class("triage-icon-btn")
                .attr("type", "button")
                .attr("aria-label", "Close triage")
                .attr("title", "Close (Esc)")
                .on("click", Msg.CloseTriage())
                .children(icon(h, I.close, 15)),
            ),
          ),

          // Flush 3px architectural fold crease (zero gold dots)
          h.div
            .class("triage-progress-track")
            .attr("role", "progressbar")
            .attr("aria-valuemin", "0")
            .attr("aria-valuemax", String(Math.max(1, sessionTotal)))
            .attr("aria-valuenow", String(doneCount))
            .children(
              h.div
                .class("triage-progress-fill", remaining === 0 && "is-done")
                .attr("style", `width:${pct}%`),
            ),

          // Full-bleed Matte Sumi Ink raw `.leaf` strip above calm Fold White reading UI (DESIGN.md §1–2)
          current ? renderRawLeafSnippet(h, model.source, current.line, current.endLine) : null,

          // Body: unboxed Scripture & proposal directly on Fold White / Ink paper
          current
            ? h.div.class("triage-body").children(
                current.ref
                  ? renderVerseExcerpt(
                      h,
                      current.ref,
                      model.translation,
                      current.kind === "mark" ? current.mark.quote : null,
                      current.kind === "mark" ? current.mark.style : null,
                      `tv:${current.key}`,
                    )
                  : null,
                current.ref ? h.hr.class("triage-rule") : null,
                renderArtifactBody(h, current, model.translation),
              )
            : h.div.class("triage-done").children(
                h.span.class("triage-done-badge").children(icon(h, I.check, 18)),
                h.h3.class("triage-done-title").children(
                  doneCount > 0 ? "All reviewed" : "No proposals",
                ),
                doneCount > 0
                  ? h.div.class("triage-done-tally").children(
                      h.span.class("triage-tally-ok").children(
                        icon(h, I.check, 12),
                        String(model.triageVerifiedCount),
                      ),
                      h.span.class("triage-tally-del").children(
                        icon(h, I.trash, 12),
                        String(model.triageDismissedCount),
                      ),
                    )
                  : null,
                h.div.class("triage-done-actions").children(
                  canUndo
                    ? h.button
                        .class("triage-outline-icon-btn")
                        .attr("type", "button")
                        .attr("aria-label", "Undo last action")
                        .attr("title", "Undo (Z)")
                        .on("click", Msg.TriageUndo())
                        .children(icon(h, I.history, 15))
                    : null,
                  h.button
                    .class("triage-solid-ok-btn")
                    .attr("type", "button")
                    .attr("aria-label", "Done")
                    .on("click", Msg.CloseTriage())
                    .children(icon(h, I.check, 15)),
                ),
              ),

          // Flush hairline-divided architectural action bar (Uncut Washi Sheet)
          current
            ? h.div.class("triage-actions", canGoPrev && "has-back").children(
                canGoPrev
                  ? h.button
                      .class("triage-act is-back")
                      .attr("type", "button")
                      .attr("aria-label", "Previous skipped proposal")
                      .attr("title", "Back (←)")
                      .on("click", Msg.TriagePrevSkipped())
                      .children(icon(h, I.chevLeft, 16))
                  : null,
                h.button
                  .class("triage-act is-dismiss")
                  .attr("type", "button")
                  .attr("aria-label", "Dismiss AI proposal")
                  .attr("title", "Dismiss (D / Backspace)")
                  .on("click", Msg.TriageDismissCurrent())
                  .children(icon(h, I.trash, 14), "Dismiss"),
                h.button
                  .class("triage-act is-skip")
                  .attr("type", "button")
                  .attr("disabled", queue.length <= 1 ? "true" : undefined)
                  .attr("aria-label", "Skip proposal")
                  .attr("title", "Skip (S / →)")
                  .on("click", Msg.TriageSkipCurrent())
                  .children(icon(h, I.skipForward, 13), "Skip"),
                h.button
                  .class("triage-act is-verify")
                  .attr("type", "button")
                  .attr("aria-label", `Verify as ${verifierName}`)
                  .attr("title", `Verify as ${verifierName} (V / Enter)`)
                  .on("click", Msg.TriageVerifyCurrent())
                  .children(icon(h, I.check, 14), "Verify"),
              )
            : null,
        ),
    );
}
