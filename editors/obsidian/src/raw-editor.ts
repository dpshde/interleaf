import {
  acceptCompletion,
  autocompletion,
  completionKeymap,
  completionStatus,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { linter, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  highlightActiveLine,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { InterleafEngine, LeafHighlightToken } from "../../../packages/interleaf/index.js";
import {
  computeSmartEnterIndent,
  normalizeActorSetting,
  todayIso,
  tryDiagnosticFix,
} from "./engine.js";

const NON_WORD_TRIGGER_CHARS = new Set(["@", "#", "[", ":", ".", "-", ">", "=", " "]);
const EXTERNAL_SYNC = Annotation.define<boolean>();

const V11N_VALUES = new Set(["eng", "org", "lxx", "cath"]);
const REL_VALUES = new Set(["see", "parallel", "quotes", "alludes", "fulfills", "contrasts"]);
const WHERE_FIELDS = new Set([
  "ref",
  "from",
  "to",
  "links",
  "scope",
  "book",
  "testament",
  "section",
  "by",
  "actor",
  "verified",
  "trusted",
  "style",
  "tag",
  "rel",
  "plan",
  "tr",
  "date",
  "kind",
  "has",
  "bidirectional",
  "text",
  "word",
  "strongs",
  "entity",
]);

interface StyledSpan {
  readonly from: number;
  readonly to: number;
  readonly cls: string;
}

export interface RawLeafEditorOptions {
  readonly container: HTMLElement;
  readonly initialValue: string;
  readonly readableLineLength: boolean;
  readonly showLineNumbers?: boolean;
  readonly getEngine: () => InterleafEngine | null;
  readonly getActor: () => string;
  readonly onChange: (nextValue: string) => void;
}

function mapCompletionType(kind: string): string {
  switch (kind) {
    case "ref":
    case "book":
      return "variable";
    case "style":
      return "enum";
    case "tag":
    case "directive":
      return "keyword";
    case "actor":
    case "blame":
      return "namespace";
    case "strongs":
      return "constant";
    case "field":
    case "meta":
      return "property";
    default:
      return "text";
  }
}

/**
 * Rich note-body tokenizer (invoked via `engine.tokenizeScript`'s `tokenizeNoteBodyLine` hook):
 * highlights bullets, `[[REF]]` links, `@REF` anchors, Strong's codes (`G2631`/`H2617`),
 * `**bold**`, `*italic*`, and `` `code` `` inside indented `note:` prose.
 */
function tokenizeRichNoteBody(line: string, engine: InterleafEngine): StyledSpan[] {
  const spans: StyledSpan[] = [];
  if (!line) return spans;

  let cursor = 0;
  const bulletMatch = /^(\s*)([-*])(\s+)/.exec(line);
  if (bulletMatch) {
    const start = bulletMatch[1].length;
    const end = start + bulletMatch[2].length;
    spans.push({ from: start, to: end, cls: "il-tok-bullet" });
    cursor = end + bulletMatch[3].length;
  }

  const body = line.slice(cursor);
  const tokenRe =
    /(\[\[[^\]]+\]\])|(\b[GH]\d{1,5}\b)|(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(#[A-Za-z][A-Za-z0-9_-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(body)) !== null) {
    const start = cursor + m.index;
    const tok = m[0];
    const end = start + tok.length;

    if (m[1]) {
      const inner = tok.slice(2, -2).trim();
      if (engine.parseRef(inner)) {
        spans.push({ from: start, to: start + 2, cls: "il-tok-bracket" });
        spans.push({ from: start + 2, to: end - 2, cls: "il-tok-ref" });
        spans.push({ from: end - 2, to: end, cls: "il-tok-bracket" });
      }
    } else if (m[2]) {
      spans.push({ from: start, to: end, cls: "il-tok-strongs" });
    } else if (m[3]) {
      spans.push({ from: start, to: end, cls: "il-tok-md-code" });
    } else if (m[4]) {
      spans.push({ from: start, to: start + 2, cls: "il-tok-md-marker" });
      spans.push({ from: start + 2, to: end - 2, cls: "il-tok-md-bold" });
      spans.push({ from: end - 2, to: end, cls: "il-tok-md-marker" });
    } else if (m[5]) {
      spans.push({ from: start, to: start + 1, cls: "il-tok-md-marker" });
      spans.push({ from: start + 1, to: end - 1, cls: "il-tok-md-italic" });
      spans.push({ from: end - 1, to: end, cls: "il-tok-md-marker" });
    } else if (m[6]) {
      spans.push({ from: start, to: end, cls: "il-tok-tag" });
    }
  }
  return spans;
}

/**
 * Splits a quoted string token to highlight embedded `[[REF]]` links and Strong's codes
 * (`G2631`/`H2617`) inside single-line notes (`note "Compare ... [[GAL.4.6]]."`).
 */
function pushStringSpans(
  spans: StyledSpan[],
  start: number,
  text: string,
  baseCls: string,
  engine: InterleafEngine,
): void {
  const innerRe = /(\[\[[^\]]+\]\])|(\b[GH]\d{1,5}\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = innerRe.exec(text)) !== null) {
    if (m.index > last) {
      spans.push({ from: start + last, to: start + m.index, cls: baseCls });
    }
    const tokStart = start + m.index;
    const tok = m[0];
    const tokEnd = tokStart + tok.length;
    if (m[1] && engine.parseRef(tok.slice(2, -2).trim())) {
      spans.push({ from: tokStart, to: tokStart + 2, cls: "il-tok-bracket" });
      spans.push({ from: tokStart + 2, to: tokEnd - 2, cls: "il-tok-ref" });
      spans.push({ from: tokEnd - 2, to: tokEnd, cls: "il-tok-bracket" });
    } else if (m[2]) {
      spans.push({ from: tokStart, to: tokEnd, cls: "il-tok-strongs" });
    } else {
      spans.push({ from: tokStart, to: tokEnd, cls: baseCls });
    }
    last = m.index + tok.length;
  }
  if (last < text.length) {
    spans.push({ from: start + last, to: start + text.length, cls: baseCls });
  }
}

/**
 * Refines single-source `engine.tokenizeScript` tokens with context-aware semantic classes:
 * - `mark <style> "phrase"` tints the quoted phrase with `<style>` wash right in Source mode
 * - `where` query fields (`ref`, `strongs`, `book`, etc.) get subtle field styling
 * - `[rel parallel]`, `[tr ESV]`, `[date 2026-12-15]`, `v11n eng` get crisp contextual classes
 */
function buildLineSpansFromTokens(
  lineText: string,
  tokens: readonly LeafHighlightToken[],
  engine: InterleafEngine,
): StyledSpan[] {
  const spans: StyledSpan[] = [];
  const trimmed = lineText.trimStart();
  const isWhereLine = /^where\b/i.test(trimmed);
  let pos = 0;
  let prevNonSpace = "";
  let inBracket = false;
  let activeMarkStyle: string | null = null;

  for (const tok of tokens) {
    const start = pos;
    const end = pos + tok.text.length;
    pos = end;

    if (!tok.text.trim()) continue;

    const lower = tok.text.toLowerCase();

    if (tok.kind === "bracket") {
      if (tok.text === "[") inBracket = true;
      else if (tok.text === "]") inBracket = false;
      spans.push({ from: start, to: end, cls: "il-tok-bracket" });
      prevNonSpace = tok.text;
      continue;
    }

    if (tok.kind.startsWith("style-")) {
      activeMarkStyle = tok.kind.slice(6);
      spans.push({ from: start, to: end, cls: `il-tok-${tok.kind}` });
      prevNonSpace = lower;
      continue;
    }

    if (tok.kind === "string") {
      const cls =
        activeMarkStyle && !inBracket
          ? `il-tok-string il-tok-mark-quote-${activeMarkStyle}`
          : "il-tok-string";
      pushStringSpans(spans, start, tok.text, cls, engine);
      if (!inBracket) activeMarkStyle = null;
      prevNonSpace = tok.kind;
      continue;
    }

    if (tok.kind === "plain") {
      if (prevNonSpace === "v11n" && V11N_VALUES.has(lower)) {
        spans.push({ from: start, to: end, cls: "il-tok-ref" });
      } else if (prevNonSpace === "rel" && REL_VALUES.has(lower)) {
        spans.push({ from: start, to: end, cls: "il-tok-rel" });
      } else if (prevNonSpace === "tr" && /^[A-Za-z][A-Za-z0-9-]{1,9}$/.test(tok.text)) {
        spans.push({ from: start, to: end, cls: "il-tok-ref" });
      } else if (inBracket && lower === "date") {
        spans.push({ from: start, to: end, cls: "il-tok-header-kw" });
      } else if (isWhereLine && WHERE_FIELDS.has(lower)) {
        spans.push({ from: start, to: end, cls: "il-tok-field" });
      }
      prevNonSpace = lower;
      continue;
    }

    spans.push({ from: start, to: end, cls: `il-tok-${tok.kind}` });
    prevNonSpace = lower;
  }

  return spans;
}

function buildSyntaxPlugin(getEngine: () => InterleafEngine | null): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private cachedRaw: string | null = null;
      private cachedTokens: readonly (readonly LeafHighlightToken[])[] = [];
      private cachedNoteLines = new Set<number>();

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.buildDecorations(update.view);
        }
      }

      private ensureTokens(engine: InterleafEngine, raw: string, lineCount: number): void {
        if (this.cachedRaw === raw) return;
        this.cachedRaw = raw;
        const noteBodyLines = new Set<number>();
        const tokenLines = engine.tokenizeScript(raw, {
          tokenizeNoteBodyLine: (ln) => [{ kind: "plain", text: `\u0000${ln}` }],
        });
        const count = Math.min(tokenLines.length, lineCount);
        for (let i = 0; i < count; i++) {
          const row = tokenLines[i];
          if (row.length === 1 && row[0].kind === "plain" && row[0].text.startsWith("\u0000")) {
            noteBodyLines.add(i);
          }
        }
        this.cachedTokens = tokenLines;
        this.cachedNoteLines = noteBodyLines;
      }

      private buildDecorations(view: EditorView): DecorationSet {
        const engine = getEngine();
        if (!engine) return Decoration.none;

        const doc = view.state.doc;
        const raw = doc.toString();
        this.ensureTokens(engine, raw, doc.lines);

        const builder = new RangeSetBuilder<unknown>();
        const tokenLines = this.cachedTokens;
        const noteBodyLines = this.cachedNoteLines;
        const maxLine = Math.min(tokenLines.length, doc.lines);
        if (maxLine === 0) return Decoration.none;

        // Only emit CM6 marks for visible viewport ranges (+40-line buffer) so large `.leaf` files stay 60fps
        const ranges =
          view.visibleRanges && view.visibleRanges.length > 0
            ? view.visibleRanges
            : [{ from: 0, to: doc.length }];
        let lastAddedLine = 0;

        for (const r of ranges) {
          const startLine = Math.max(lastAddedLine + 1, doc.lineAt(r.from).number - 40);
          const endLine = Math.min(maxLine, doc.lineAt(Math.min(doc.length, r.to)).number + 40);
          for (let lineNum = startLine; lineNum <= endLine; lineNum++) {
            lastAddedLine = lineNum;
            const i = lineNum - 1;
            const line = doc.line(lineNum);
            const trimmed = line.text.trim();
            const isNoteBody = noteBodyLines.has(i);

            if (isNoteBody) {
              builder.add(line.from, line.from, Decoration.line({ class: "il-cm-line-note" }));
            } else if (/^@/.test(line.text)) {
              builder.add(line.from, line.from, Decoration.line({ class: "il-cm-line-anchor" }));
            } else if (/^(?:chain|rule)\b/i.test(line.text)) {
              builder.add(line.from, line.from, Decoration.line({ class: "il-cm-line-decl" }));
            } else if (/^(?:title|v11n|by|date)\b/i.test(line.text)) {
              builder.add(line.from, line.from, Decoration.line({ class: "il-cm-line-header" }));
            }

            if (!trimmed) continue;

            const spans = isNoteBody
              ? tokenizeRichNoteBody(line.text, engine)
              : buildLineSpansFromTokens(line.text, tokenLines[i], engine);

            for (const sp of spans) {
              const from = line.from + sp.from;
              const to = Math.min(line.to, line.from + sp.to);
              if (to > from) {
                builder.add(from, to, Decoration.mark({ class: sp.cls }));
              }
            }
          }
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

function buildCompletionSource(
  getEngine: () => InterleafEngine | null,
  getActor: () => string,
): (ctx: CompletionContext) => CompletionResult | null {
  return (ctx) => {
    const engine = getEngine();
    if (!engine) return null;
    const sel = ctx.state.selection.main;
    if (!ctx.explicit && sel.from !== sel.to) return null;

    const source = ctx.state.doc.toString();
    try {
      const res = engine.completeLeaf({
        mode: "script",
        text: source,
        source,
        cursor: ctx.pos,
        manual: ctx.explicit,
        activeActor: getActor(),
        todayIso: todayIso(),
      });
      const items = (res.items ?? []).slice(0, 14);
      if (items.length === 0) return null;

      const options: Completion[] = items.map((item, idx) => ({
        label: item.label,
        detail: item.detail || undefined,
        type: item.styleName ? `il-style-${item.styleName}` : mapCompletionType(item.kind),
        boost: 100 - idx,
        apply: (view) => {
          const docLen = view.state.doc.length;
          const from = Math.max(0, Math.min(docLen, item.replaceStart));
          const to = Math.max(from, Math.min(docLen, item.replaceEnd));
          const nextLen = docLen - (to - from) + item.insertText.length;
          const caret = Math.max(0, Math.min(nextLen, item.caretOffset));
          view.dispatch({
            changes: { from, to, insert: item.insertText },
            selection: { anchor: caret },
            scrollIntoView: true,
          });
          if (item.chain) {
            window.setTimeout(() => startCompletion(view), 0);
          }
        },
      }));

      let minFrom = ctx.pos;
      for (const item of items) {
        const clamped = Math.max(0, Math.min(ctx.pos, item.replaceStart));
        if (clamped < minFrom) minFrom = clamped;
      }
      return { from: minFrom, to: ctx.pos, options, filter: false };
    } catch {
      return null;
    }
  };
}

function buildLinter(
  getEngine: () => InterleafEngine | null,
  getActor: () => string,
): Extension {
  return linter(
    (view) => {
      const engine = getEngine();
      if (!engine) return [];
      const source = view.state.doc.toString();
      const parsed = engine.parse(source);
      if (parsed.diagnostics.length === 0) return [];
      const actor = normalizeActorSetting(engine, getActor());
      const out: CmDiagnostic[] = [];

      const diags = parsed.diagnostics.slice(0, 80);
      for (const d of diags) {
        const lineNum = Math.max(1, Math.min(view.state.doc.lines, d.line));
        const line = view.state.doc.line(lineNum);
        const leadWs = line.text.length - line.text.trimStart().length;
        const from = Math.min(line.to, line.from + leadWs);
        const to = Math.max(from, line.to);
        const fixed = diags.length <= 16 ? tryDiagnosticFix(engine, source, d.code, d.line, actor) : null;

        out.push({
          from,
          to,
          severity: d.severity === "error" ? "error" : "warning",
          source: "interleaf",
          message: `[${d.code}] ${d.message}`,
          actions: fixed
            ? [
                {
                  name: "Fix",
                  apply(v) {
                    v.dispatch({
                      changes: { from: 0, to: v.state.doc.length, insert: fixed },
                    });
                  },
                },
              ]
            : undefined,
        });
      }
      return out;
    },
    { delay: 200 },
  );
}

/**
 * Native Obsidian CodeMirror 6 editor (`@codemirror/view` + `@codemirror/state` externals)
 * with rich `.leaf` syntax highlighting, inline highlight-color quote washes, note-body
 * Strong's/Markdown/ref highlighting, caret-anchored Rust IntelliSense, and inline lint fixes.
 */
export class RawLeafEditor {
  private readonly rootEl: HTMLDivElement;
  private readonly view: EditorView;

  constructor(opts: RawLeafEditorOptions) {
    this.rootEl = opts.container.createDiv({
      cls: `markdown-source-view mod-cm6 interleaf-cm-host${opts.readableLineLength ? " is-readable-line-width" : ""}`,
    });

    const maybeStartCompletion = (view: EditorView): void => {
      const engine = opts.getEngine();
      if (!engine) return;
      const sel = view.state.selection.main;
      if (sel.head !== sel.anchor) return;
      const text = view.state.doc.toString();
      const probe = engine.completeLeaf({
        mode: "script",
        text,
        source: text,
        cursor: sel.head,
        manual: false,
        activeActor: opts.getActor(),
        todayIso: todayIso(),
      });
      if (probe.items && probe.items.length > 0) {
        window.setTimeout(() => startCompletion(view), 0);
      }
    };

    const extensions: Extension[] = [
      history(),
      EditorState.tabSize.of(2),
      indentUnit.of("  "),
      EditorView.lineWrapping,
      highlightActiveLine(),
      highlightSelectionMatches(),
      buildSyntaxPlugin(opts.getEngine),
      autocompletion({
        override: [buildCompletionSource(opts.getEngine, opts.getActor)],
        activateOnTyping: true,
        activateOnTypingDelay: 35,
        icons: false,
        maxRenderedOptions: 14,
        optionClass: (c) => (c.type?.startsWith("il-style-") ? `il-ac-opt ${c.type}` : "il-ac-opt"),
      }),
      buildLinter(opts.getEngine, opts.getActor),
      keymap.of([
        {
          key: "Enter",
          run: (view) => {
            if (completionStatus(view.state) === "active") {
              return acceptCompletion(view);
            }
            const sel = view.state.selection.main;
            if (sel.from !== sel.to) return false;
            const line = view.state.doc.lineAt(sel.head);
            const col = sel.head - line.from;
            const indent = computeSmartEnterIndent(
              line.text.slice(0, col),
              line.text.slice(col),
            );
            const insert = `\n${indent}`;
            const nextPos = sel.head + insert.length;
            view.dispatch({
              changes: { from: sel.from, to: sel.to, insert },
              selection: { anchor: nextPos },
              scrollIntoView: true,
            });
            maybeStartCompletion(view);
            return true;
          },
        },
        {
          key: "Backspace",
          run: (view) => {
            const sel = view.state.selection.main;
            if (sel.from !== sel.to) return false;
            const line = view.state.doc.lineAt(sel.head);
            const col = sel.head - line.from;
            if (col >= 2 && /^ +$/.test(line.text.slice(0, col))) {
              const drop = col % 2 === 0 ? 2 : 1;
              const from = sel.head - drop;
              view.dispatch({
                changes: { from, to: sel.head, insert: "" },
                selection: { anchor: from },
                scrollIntoView: true,
              });
              maybeStartCompletion(view);
              return true;
            }
            return false;
          },
        },
        {
          key: "Tab",
          preventDefault: true,
          shift: (view) => {
            const ok = indentLess(view);
            if (ok) maybeStartCompletion(view);
            return ok;
          },
          run: (view) => {
            if (completionStatus(view.state) != null) return acceptCompletion(view);
            const ok = indentMore(view);
            if (ok) maybeStartCompletion(view);
            return ok;
          },
        },
        { key: "Alt-Space", run: startCompletion },
        ...completionKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) {
          // Clicking or arrowing onto an empty block body line or indented statement slot
          // wakes IntelliSense automatically whenever Rust has auto-recommendations
          // (staying quiet inside `note:` prose, `:::` drafts, and after Escape dismissal).
          if (update.selectionSet && completionStatus(update.state) == null) {
            const sel = update.state.selection.main;
            if (
              sel.head === sel.anchor &&
              update.state.doc.lineAt(sel.head).text.trim().length === 0
            ) {
              maybeStartCompletion(update.view);
            }
          }
          return;
        }
        if (update.transactions.some((tr) => tr.annotation(EXTERNAL_SYNC))) return;
        const text = update.state.doc.toString();
        opts.onChange(text);

        // CodeMirror's `activateOnTyping` skips non-word chars (`@`, `#`, `[`, `.`, space)
        // and deletions onto indented statement slots; ask single-source Rust whether to wake.
        const isTyping = update.transactions.some(
          (tr) => tr.isUserEvent("input.type") || tr.isUserEvent("input.indent"),
        );
        const isDelete = update.transactions.some(
          (tr) => tr.isUserEvent("delete.backward") || tr.isUserEvent("delete.forward"),
        );
        const sel = update.state.selection.main;
        if (sel.head === sel.anchor && sel.head > 0) {
          const prev = text[sel.head - 1];
          if (isTyping && NON_WORD_TRIGGER_CHARS.has(prev)) {
            maybeStartCompletion(update.view);
          } else if (
            isDelete &&
            completionStatus(update.state) == null &&
            update.state.doc.lineAt(sel.head).text.trim().length === 0
          ) {
            maybeStartCompletion(update.view);
          }
        }
      }),
    ];

    if (opts.showLineNumbers) {
      extensions.unshift(lineNumbers());
    }

    const state = EditorState.create({
      doc: opts.initialValue,
      extensions,
    });

    this.view = new EditorView({ state, parent: this.rootEl });
  }

  getValue(): string {
    return this.view.state.doc.toString();
  }

  setValue(next: string): void {
    const cur = this.view.state.doc.toString();
    if (next === cur) return;
    this.view.dispatch({
      changes: { from: 0, to: cur.length, insert: next },
      annotations: EXTERNAL_SYNC.of(true),
    });
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    this.view.destroy();
    this.rootEl.remove();
  }
}
