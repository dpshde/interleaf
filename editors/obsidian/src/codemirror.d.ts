declare module "@codemirror/state" {
  export type Extension = unknown;

  export interface Line {
    readonly from: number;
    readonly to: number;
    readonly number: number;
    readonly text: string;
  }

  export interface Text {
    readonly length: number;
    readonly lines: number;
    toString(): string;
    line(n: number): Line;
    lineAt(pos: number): Line;
  }

  export interface SelectionRange {
    readonly from: number;
    readonly to: number;
    readonly head: number;
    readonly anchor: number;
  }

  export interface EditorSelection {
    readonly main: SelectionRange;
  }

  export interface TransactionSpec {
    changes?: { from: number; to?: number; insert?: string };
    selection?: { anchor: number; head?: number };
    annotations?: unknown;
    scrollIntoView?: boolean;
  }

  export class Annotation<T> {
    static define<T>(): { of(value: T): unknown };
  }

  export class RangeSetBuilder<T> {
    add(from: number, to: number, value: T): void;
    finish(): unknown;
  }

  export class EditorState {
    readonly doc: Text;
    readonly selection: EditorSelection;
    static tabSize: { of(value: number): Extension };
    static create(config: { doc?: string; extensions?: Extension[] }): EditorState;
  }
}

declare module "@codemirror/view" {
  import type { EditorState, Extension, TransactionSpec } from "@codemirror/state";

  export interface KeyBinding {
    key?: string;
    mac?: string;
    run?: (view: EditorView) => boolean;
    shift?: (view: EditorView) => boolean;
    preventDefault?: boolean;
  }

  export interface ViewUpdate {
    readonly view: EditorView;
    readonly state: EditorState;
    readonly docChanged: boolean;
    readonly selectionSet: boolean;
    readonly viewportChanged: boolean;
    readonly transactions: readonly {
      annotation<T>(type: unknown): T | undefined;
      isUserEvent(type: string): boolean;
    }[];
  }

  export type DecorationSet = unknown;

  export class Decoration {
    static none: DecorationSet;
    static mark(spec: { class?: string; attributes?: Record<string, string> }): unknown;
    static line(spec: { class?: string; attributes?: Record<string, string> }): unknown;
  }

  export class ViewPlugin<V> {
    static fromClass<V>(
      cls: new (view: EditorView) => V,
      spec?: { decorations?: (v: V) => DecorationSet },
    ): Extension;
  }

  export const keymap: {
    of(bindings: readonly KeyBinding[]): Extension;
  };

  export function highlightActiveLine(): Extension;
  export function lineNumbers(): Extension;

  export class EditorView {
    readonly state: EditorState;
    readonly dom: HTMLElement;
    readonly visibleRanges: readonly { readonly from: number; readonly to: number }[];
    static lineWrapping: Extension;
    static updateListener: { of(fn: (update: ViewUpdate) => void): Extension };
    static theme(spec: Record<string, Record<string, string | number>>): Extension;
    constructor(config: { state: EditorState; parent: HTMLElement });
    dispatch(spec: TransactionSpec): void;
    focus(): void;
    destroy(): void;
  }
}

declare module "@codemirror/commands" {
  import type { Extension } from "@codemirror/state";
  import type { EditorView, KeyBinding } from "@codemirror/view";

  export const defaultKeymap: readonly KeyBinding[];
  export const historyKeymap: readonly KeyBinding[];
  export function history(): Extension;
  export function indentMore(view: EditorView): boolean;
  export function indentLess(view: EditorView): boolean;
}

declare module "@codemirror/language" {
  import type { Extension } from "@codemirror/state";

  export const indentUnit: { of(unit: string): Extension };
}

declare module "@codemirror/autocomplete" {
  import type { EditorState, Extension } from "@codemirror/state";
  import type { EditorView } from "@codemirror/view";

  export interface Completion {
    label: string;
    detail?: string;
    type?: string;
    boost?: number;
    apply?:
      | string
      | ((view: EditorView, completion: Completion, from: number, to: number) => void);
  }

  export interface CompletionResult {
    from: number;
    to?: number;
    options: readonly Completion[];
    filter?: boolean;
  }

  export interface CompletionContext {
    readonly state: EditorState;
    readonly pos: number;
    readonly explicit: boolean;
  }

  export type CompletionSource = (
    context: CompletionContext,
  ) => CompletionResult | null | Promise<CompletionResult | null>;

  export function autocompletion(config?: {
    override?: readonly CompletionSource[];
    activateOnTyping?: boolean;
    activateOnTypingDelay?: number;
    icons?: boolean;
    maxRenderedOptions?: number;
    optionClass?: (completion: Completion) => string;
  }): Extension;
  export const completionKeymap: readonly import("@codemirror/view").KeyBinding[];
  export function acceptCompletion(view: EditorView): boolean;
  export function startCompletion(view: EditorView): boolean;
  export function completionStatus(state: EditorState): "active" | "pending" | null;
}

declare module "@codemirror/lint" {
  import type { Extension } from "@codemirror/state";
  import type { EditorView } from "@codemirror/view";

  export interface LintAction {
    name: string;
    apply(view: EditorView, from: number, to: number): void;
  }

  export interface Diagnostic {
    from: number;
    to: number;
    severity: "info" | "warning" | "error";
    message: string;
    source?: string;
    actions?: readonly LintAction[];
  }

  export function linter(
    source: (view: EditorView) => readonly Diagnostic[] | Promise<readonly Diagnostic[]>,
    config?: { delay?: number },
  ): Extension;
}

declare module "@codemirror/search" {
  import type { Extension } from "@codemirror/state";
  import type { KeyBinding } from "@codemirror/view";

  export const searchKeymap: readonly KeyBinding[];
  export function highlightSelectionMatches(): Extension;
}
