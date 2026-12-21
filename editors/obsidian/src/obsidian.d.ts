declare module "obsidian" {
  export interface PluginManifest {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly minAppVersion: string;
    readonly dir?: string;
  }

  export interface DataAdapter {
    readBinary(normalizedPath: string): Promise<ArrayBuffer>;
  }

  export interface Vault {
    readonly adapter: DataAdapter;
  }

  export interface App {
    readonly vault: Vault;
  }

  export interface TFile {
    readonly basename: string;
  }

  export class WorkspaceLeaf {}

  export class Notice {
    constructor(message: string);
  }

  export function setIcon(parent: HTMLElement, iconId: string): void;

  export abstract class View {
    readonly app: App;
    readonly leaf: WorkspaceLeaf;
    readonly contentEl: HTMLElement;
    constructor(leaf: WorkspaceLeaf);
    abstract getViewType(): string;
    abstract getDisplayText(): string;
    getIcon(): string;
    onOpen(): Promise<void>;
    onClose(): Promise<void>;
  }

  export abstract class TextFileView extends View {
    data: string;
    file: TFile | null;
    requestSave(): void;
    abstract getViewData(): string;
    abstract setViewData(data: string, clear: boolean): void;
    abstract clear(): void;
  }

  export abstract class Plugin {
    readonly app: App;
    readonly manifest: PluginManifest;
    registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
    registerExtensions(extensions: string[], viewType: string): void;
    registerMarkdownCodeBlockProcessor(
      language: string,
      handler: (source: string, el: HTMLElement) => unknown,
    ): void;
    onload(): Promise<void> | void;
    onunload(): void;
  }
}

interface HTMLElement {
  empty(): void;
  addClass(...classes: string[]): void;
  removeClass(...classes: string[]): void;
  setText(text: string): void;
  createDiv(o?: { cls?: string }): HTMLDivElement;
  createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    o?: { cls?: string; attr?: Record<string, string> },
  ): HTMLElementTagNameMap[K];
  createEl(
    tag: string,
    o?: { cls?: string; attr?: Record<string, string> },
  ): HTMLElement;
}
