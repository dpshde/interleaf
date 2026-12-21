declare module "vscode" {
  export type Thenable<T> = PromiseLike<T>;

  export interface Disposable {
    dispose(): unknown;
  }

  export interface Uri {
    toString(): string;
  }

  export class Position {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number);
  }

  export class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
    constructor(start: Position, end: Position);
  }

  export interface TextLine {
    readonly text: string;
  }

  export interface TextDocument {
    readonly uri: Uri;
    readonly languageId: string;
    readonly lineCount: number;
    getText(range?: Range): string;
    lineAt(line: number): TextLine;
    positionAt(offset: number): Position;
    offsetAt(position: Position): number;
  }

  export interface TextEditor {
    readonly document: TextDocument;
  }

  export interface TextDocumentChangeEvent {
    readonly document: TextDocument;
  }

  export interface ConfigurationChangeEvent {
    affectsConfiguration(section: string, scope?: Uri): boolean;
  }

  export interface WorkspaceConfiguration {
    get<T>(section: string, defaultValue: T): T;
  }

  export class WorkspaceEdit {
    set(uri: Uri, edits: TextEdit[]): void;
  }

  export class TextEdit {
    static replace(range: Range, newText: string): TextEdit;
  }

  export enum DiagnosticSeverity {
    Error = 0,
    Warning = 1,
    Information = 2,
    Hint = 3,
  }

  export class Diagnostic {
    source?: string;
    code?: string | number;
    constructor(range: Range, message: string, severity?: DiagnosticSeverity);
  }

  export interface DiagnosticCollection extends Disposable {
    set(uri: Uri, diagnostics: readonly Diagnostic[] | undefined): void;
    delete(uri: Uri): void;
  }

  export enum CompletionItemKind {
    Text = 0,
    Property = 9,
    Keyword = 13,
    Snippet = 14,
    Color = 15,
    Reference = 17,
    Constant = 20,
    Event = 22,
    Operator = 23,
    User = 24,
  }

  export enum CompletionTriggerKind {
    Invoke = 0,
    TriggerCharacter = 1,
    TriggerForIncompleteCompletions = 2,
  }

  export interface Command {
    command: string;
    title: string;
  }

  export class CompletionItem {
    detail?: string;
    insertText?: string;
    range?: Range;
    sortText?: string;
    command?: Command;
    constructor(label: string, kind?: CompletionItemKind);
  }

  export interface CompletionContext {
    readonly triggerKind: CompletionTriggerKind;
  }

  export class MarkdownString {
    appendMarkdown(value: string): this;
  }

  export class Hover {
    constructor(contents: MarkdownString, range?: Range);
  }

  export interface DocumentFilter {
    readonly language: string;
  }

  export interface CancellationToken {
    readonly isCancellationRequested: boolean;
  }

  export interface ExtensionContext {
    readonly extensionPath: string;
    readonly subscriptions: Disposable[];
  }

  export namespace workspace {
    export const textDocuments: readonly TextDocument[];
    export function getConfiguration(section?: string, scope?: Uri): WorkspaceConfiguration;
    export function applyEdit(edit: WorkspaceEdit): Thenable<boolean>;
    export function onDidOpenTextDocument(listener: (doc: TextDocument) => unknown): Disposable;
    export function onDidSaveTextDocument(listener: (doc: TextDocument) => unknown): Disposable;
    export function onDidChangeTextDocument(listener: (ev: TextDocumentChangeEvent) => unknown): Disposable;
    export function onDidCloseTextDocument(listener: (doc: TextDocument) => unknown): Disposable;
    export function onDidChangeConfiguration(listener: (ev: ConfigurationChangeEvent) => unknown): Disposable;
  }

  export namespace window {
    export const activeTextEditor: TextEditor | undefined;
  }

  export namespace languages {
    export function createDiagnosticCollection(name?: string): DiagnosticCollection;
    export function registerCompletionItemProvider(
      selector: DocumentFilter,
      provider: {
        provideCompletionItems(
          doc: TextDocument,
          position: Position,
          token: CancellationToken,
          context: CompletionContext,
        ): CompletionItem[] | undefined;
      },
      ...triggerCharacters: string[]
    ): Disposable;
    export function registerDocumentFormattingEditProvider(
      selector: DocumentFilter,
      provider: {
        provideDocumentFormattingEdits(doc: TextDocument): TextEdit[];
      },
    ): Disposable;
    export function registerHoverProvider(
      selector: DocumentFilter,
      provider: {
        provideHover(doc: TextDocument, position: Position): Hover | undefined;
      },
    ): Disposable;
  }

  export namespace commands {
    export function registerCommand(command: string, callback: () => unknown): Disposable;
  }
}
