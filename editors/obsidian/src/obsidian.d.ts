declare module "obsidian" {
  export interface PluginManifest {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly minAppVersion: string;
    readonly dir?: string;
  }

  export interface EventRef {
    readonly _eventRefBrand?: unique symbol;
  }

  export class Component {
    load(): void;
    onload(): void | Promise<void>;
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
    write(normalizedPath: string, data: string): Promise<void>;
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
    getAbstractFileByPath(path: string): TAbstractFile | null;
    read(file: TFile): Promise<string>;
    modify(file: TFile, data: string): Promise<void>;
    create(path: string, data: string): Promise<TFile>;
    createFolder(path: string): Promise<TFolder>;
    on(name: "modify", callback: (file: TAbstractFile) => unknown): EventRef;
  }

  export interface Workspace {
    getLeaf(newLeaf?: boolean | "tab" | "split" | "window"): WorkspaceLeaf;
    getActiveViewOfType<T extends View>(type: new (...args: never[]) => T): T | null;
    getActiveFile(): TFile | null;
    openLinkText(linktext: string, sourcePath: string, newLeaf?: boolean): Promise<void>;
    on(
      name: "file-menu",
      callback: (menu: Menu, file: TAbstractFile, source: string, leaf?: WorkspaceLeaf) => unknown,
    ): EventRef;
  }

  export interface App {
    readonly vault: Vault;
    readonly workspace: Workspace;
    loadLocalStorage?(key: string): unknown;
    saveLocalStorage?(key: string, data: unknown): void;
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
    onClick(cb: (evt: MouseEvent | KeyboardEvent) => unknown): this;
  }

  export class Menu {
    addItem(cb: (item: MenuItem) => unknown): this;
    addSeparator(): this;
  }

  export interface Command {
    id: string;
    name: string;
    icon?: string;
    callback?: () => unknown;
    checkCallback?: (checking: boolean) => boolean | void;
  }

  export interface RequestUrlParam {
    url: string;
    method?: string;
    contentType?: string;
    body?: string | ArrayBuffer;
    headers?: Record<string, string>;
    throw?: boolean;
  }

  export interface RequestUrlResponse {
    readonly status: number;
    readonly headers: Record<string, string>;
    readonly arrayBuffer: ArrayBuffer;
    readonly json: unknown;
    readonly text: string;
  }

  export function requestUrl(request: RequestUrlParam | string): Promise<RequestUrlResponse>;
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
    abstract getViewData(): string;
    abstract setViewData(data: string, clear: boolean): void;
    abstract clear(): void;
  }

  export class TextComponent {
    readonly inputEl: HTMLInputElement;
    setValue(value: string): this;
    setPlaceholder(placeholder: string): this;
    onChange(cb: (value: string) => unknown): this;
  }

  export class DropdownComponent {
    addOption(value: string, display: string): this;
    setValue(value: string): this;
    onChange(cb: (value: string) => unknown): this;
  }

  export class ButtonComponent {
    readonly buttonEl: HTMLButtonElement;
    setButtonText(name: string): this;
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
    addDropdown(cb: (dropdown: DropdownComponent) => unknown): this;
    addButton(cb: (button: ButtonComponent) => unknown): this;
  }

  export interface SettingControlBase<V, K extends string = string> {
    key: K;
    defaultValue?: V;
    disabled?: boolean | (() => boolean);
  }

  export interface SettingTextControl<K extends string = string> extends SettingControlBase<string, K> {
    type: "text";
    placeholder?: string;
  }

  export interface SettingDropdownControl<K extends string = string> extends SettingControlBase<string, K> {
    type: "dropdown";
    options: Record<string, string>;
  }

  export type SettingControl<K extends string = string> =
    | SettingTextControl<K>
    | SettingDropdownControl<K>;

  export interface SettingDefinitionBase {
    name: string;
    id?: string;
    desc?: string | DocumentFragment;
    aliases?: string[];
    searchable?: boolean | (() => boolean);
    visible?: boolean | (() => boolean);
  }

  export interface SettingDefinitionControl<K extends string = string> extends SettingDefinitionBase {
    control: SettingControl<K>;
    action?: never;
    render?: never;
  }

  export interface SettingDefinitionRender extends SettingDefinitionBase {
    control?: never;
    action?: never;
    render: (setting: Setting, group?: unknown) => void | (() => void);
  }

  export type SettingDefinition<K extends string = string> =
    | SettingDefinitionControl<K>
    | SettingDefinitionRender;

  export interface SettingDefinitionGroup<K extends string = string> {
    type: "group";
    id?: string;
    heading?: string;
    items?: SettingDefinition<K>[];
    visible?: boolean | (() => boolean);
  }

  export type SettingDefinitionItem<K extends string = string> =
    | SettingDefinition<K>
    | SettingDefinitionGroup<K>;

  export abstract class PluginSettingTab {
    readonly app: App;
    readonly plugin: Plugin;
    readonly containerEl: HTMLElement;
    constructor(app: App, plugin: Plugin);
    getSettingDefinitions?(): SettingDefinitionItem[];
    getControlValue?(key: string): unknown;
    setControlValue?(key: string, value: unknown): void | Promise<void>;
    update?(): void;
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

declare const activeDocument: Document;
declare function createFragment(): DocumentFragment;
declare function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  o?: { cls?: string; text?: string; attr?: Record<string, string>; type?: string; value?: string },
): HTMLElementTagNameMap[K];
