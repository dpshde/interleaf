declare module "obsidian" {
  export interface PluginManifest {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly minAppVersion: string;
    readonly dir?: string;
  }

  export interface EventRef {}

  export class Component {
    load(): void;
    onload(): void;
    unload(): void;
    onunload(): void;
    addChild<T extends Component>(component: T): T;
    registerEvent(eventRef: EventRef): void;
  }

  export class MarkdownRenderChild extends Component {
    readonly containerEl: HTMLElement;
    constructor(containerEl: HTMLElement);
  }

  export class MarkdownRenderer {
    static render(
      app: App,
      markdown: string,
      el: HTMLElement,
      sourcePath: string,
      component: Component,
    ): Promise<void>;
  }

  export interface DataAdapter {
    exists(normalizedPath: string): Promise<boolean>;
    read(normalizedPath: string): Promise<string>;
    readBinary(normalizedPath: string): Promise<ArrayBuffer>;
    write(normalizedPath: string, data: string): Promise<void>;
    mkdir(normalizedPath: string): Promise<void>;
  }

  export abstract class TAbstractFile {
    readonly vault: Vault;
    readonly path: string;
    readonly name: string;
    readonly parent: TFolder | null;
  }

  export class TFile extends TAbstractFile {
    readonly basename: string;
    readonly extension: string;
  }

  export class TFolder extends TAbstractFile {
    readonly children: TAbstractFile[];
    isRoot(): boolean;
  }

  export interface Vault {
    readonly adapter: DataAdapter;
    readonly configDir: string;
    getConfig?(key: string): unknown;
    getFiles(): TFile[];
    getAbstractFileByPath(path: string): TAbstractFile | null;
    read(file: TFile): Promise<string>;
    modify(file: TFile, data: string): Promise<void>;
    process(file: TFile, fn: (data: string) => string): Promise<string>;
    create(path: string, data: string): Promise<TFile>;
    createFolder(path: string): Promise<TFolder>;
    on(name: "modify", callback: (file: TAbstractFile) => unknown): EventRef;
  }

  export interface Workspace {
    getLeaf(newLeaf?: boolean | "tab" | "split" | "window"): WorkspaceLeaf;
    getActiveViewOfType<T extends View>(type: new (...args: never[]) => T): T | null;
    getActiveFile(): TFile | null;
    getLeavesOfType(viewType: string): WorkspaceLeaf[];
    openLinkText(linktext: string, sourcePath: string, newLeaf?: boolean): Promise<void>;
    on(name: "css-change", callback: () => unknown): EventRef;
    on(
      name: "file-menu",
      callback: (menu: Menu, file: TAbstractFile, source: string, leaf?: WorkspaceLeaf) => unknown,
    ): EventRef;
  }

  export interface App {
    readonly vault: Vault;
    readonly workspace: Workspace;
  }

  export class WorkspaceLeaf {
    readonly view: View;
    openFile(file: TFile, openState?: Record<string, unknown>): Promise<void>;
  }

  export class Notice {
    constructor(message: string, timeout?: number);
  }

  export class MenuItem {
    setTitle(title: string): this;
    setIcon(icon: string | null): this;
    setChecked(checked: boolean | null): this;
    onClick(cb: (evt: MouseEvent | KeyboardEvent) => unknown): this;
  }

  export class Menu {
    addItem(cb: (item: MenuItem) => unknown): this;
    addSeparator(): this;
    showAtMouseEvent(evt: MouseEvent): this;
    showAtPosition(position: { x: number; y: number }): this;
  }

  export interface Command {
    id: string;
    name: string;
    icon?: string;
    callback?: () => unknown;
    checkCallback?: (checking: boolean) => boolean | void;
  }

  export function setIcon(parent: HTMLElement, iconId: string): void;
  export function normalizePath(path: string): string;

  export abstract class View extends Component {
    readonly app: App;
    readonly leaf: WorkspaceLeaf;
    readonly contentEl: HTMLElement;
    constructor(leaf: WorkspaceLeaf);
    abstract getViewType(): string;
    abstract getDisplayText(): string;
    getIcon(): string;
    onOpen(): Promise<void>;
    onClose(): Promise<void>;
    onPaneMenu(menu: Menu, source: string): void;
    addAction(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
  }

  export abstract class TextFileView extends View {
    data: string;
    file: TFile | null;
    requestSave(): void;
    save(clear?: boolean): Promise<void>;
    abstract getViewData(): string;
    abstract setViewData(data: string, clear: boolean): void;
    abstract clear(): void;
  }

  export class MarkdownView extends TextFileView {
    readonly file: TFile | null;
    getViewData(): string;
    setViewData(data: string, clear: boolean): void;
    clear(): void;
  }

  export class Modal {
    readonly app: App;
    readonly containerEl: HTMLElement;
    readonly modalEl: HTMLElement;
    readonly titleEl: HTMLElement;
    readonly contentEl: HTMLElement;
    constructor(app: App);
    open(): void;
    close(): void;
    onOpen(): void;
    onClose(): void;
  }

  export class TextComponent {
    readonly inputEl: HTMLInputElement;
    setValue(value: string): this;
    setPlaceholder(placeholder: string): this;
    onChange(cb: (value: string) => unknown): this;
  }

  export class TextAreaComponent {
    readonly inputEl: HTMLTextAreaElement;
    setValue(value: string): this;
    setPlaceholder(placeholder: string): this;
    onChange(cb: (value: string) => unknown): this;
  }

  export class DropdownComponent {
    readonly selectEl: HTMLSelectElement;
    addOption(value: string, display: string): this;
    setValue(value: string): this;
    onChange(cb: (value: string) => unknown): this;
  }

  export class ToggleComponent {
    setValue(value: boolean): this;
    onChange(cb: (value: boolean) => unknown): this;
  }

  export class ButtonComponent {
    readonly buttonEl: HTMLButtonElement;
    setButtonText(name: string): this;
    setIcon(icon: string): this;
    setCta(): this;
    setWarning(): this;
    setDisabled(disabled: boolean): this;
    onClick(cb: (evt: MouseEvent) => unknown): this;
  }

  export class Setting {
    readonly settingEl: HTMLElement;
    readonly descEl: HTMLElement;
    constructor(containerEl: HTMLElement);
    setName(name: string): this;
    setDesc(desc: string): this;
    setHeading(): this;
    addText(cb: (text: TextComponent) => unknown): this;
    addTextArea(cb: (text: TextAreaComponent) => unknown): this;
    addDropdown(cb: (dropdown: DropdownComponent) => unknown): this;
    addToggle(cb: (toggle: ToggleComponent) => unknown): this;
    addButton(cb: (button: ButtonComponent) => unknown): this;
  }

  export abstract class PluginSettingTab {
    readonly app: App;
    readonly plugin: Plugin;
    readonly containerEl: HTMLElement;
    constructor(app: App, plugin: Plugin);
    abstract display(): void;
    hide(): void;
  }

  export interface MarkdownPostProcessorContext {
    sourcePath: string;
    addChild(child: MarkdownRenderChild): void;
  }

  export type ObsidianProtocolData = Record<string, string>;

  export abstract class Plugin extends Component {
    readonly app: App;
    readonly manifest: PluginManifest;
    loadData(): Promise<unknown>;
    saveData(data: unknown): Promise<void>;
    addCommand(command: Command): Command;
    addRibbonIcon(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
    addStatusBarItem(): HTMLElement;
    addSettingTab(settingTab: PluginSettingTab): void;
    registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
    registerExtensions(extensions: string[], viewType: string): void;
    registerObsidianProtocolHandler(
      action: string,
      handler: (params: ObsidianProtocolData) => unknown,
    ): void;
    registerMarkdownCodeBlockProcessor(
      language: string,
      handler: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => unknown,
    ): void;
  }
}

interface HTMLElement {
  empty(): void;
  addClass(...classes: string[]): void;
  removeClass(...classes: string[]): void;
  toggleClass(cls: string, value: boolean): void;
  setText(text: string): void;
  createDiv(o?: { cls?: string; text?: string; attr?: Record<string, string> }): HTMLDivElement;
  createSpan(o?: { cls?: string; text?: string; attr?: Record<string, string> }): HTMLSpanElement;
  createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    o?: { cls?: string; text?: string; attr?: Record<string, string>; type?: string; value?: string },
  ): HTMLElementTagNameMap[K];
  createEl(
    tag: string,
    o?: { cls?: string; text?: string; attr?: Record<string, string> },
  ): HTMLElement;
}
