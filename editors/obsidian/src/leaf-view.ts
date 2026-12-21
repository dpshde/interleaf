import { Component, Menu, Notice, TextFileView, WorkspaceLeaf, setIcon } from "obsidian";
import type { InterleafEngine, OrderMode } from "../../../packages/interleaf/index.js";
import {
  applyStudyDraft,
  displayActor,
  normalizeActorSetting,
  todayIso,
  type StudyDraft,
} from "./engine.js";
import {
  createInitialNavState,
  renderCanonPreview,
  type CanonNavState,
} from "./canon-preview.js";
import { AddArtifactModal } from "./modals.js";
import { RawLeafEditor } from "./raw-editor.js";
import type { RemoteSyncStateSnapshot } from "./remote-sync.js";
import type { InterleafSettings, LeafViewMode } from "./settings.js";

export const LEAF_VIEW_TYPE = "interleaf-leaf-view";

export interface LeafViewHost {
  readonly settings: InterleafSettings;
  ensureEngine(): Promise<InterleafEngine>;
  exportLeafFileToObsidian(source: string, baseName: string, folderPath: string): Promise<void>;
  exportLeafFileToSingleMarkdown(source: string, baseName: string, folderPath: string): Promise<void>;
  getRemoteSyncState(): RemoteSyncStateSnapshot;
  pullRemoteLeaf(): Promise<void>;
  syncRemoteLeaf(): Promise<void>;
}

export class LeafFileView extends TextFileView {
  private readonly host: LeafViewHost;
  private engine: InterleafEngine | null = null;
  private mode: LeafViewMode;

  private modeActionEl: HTMLElement | null = null;
  private actionsAdded = false;
  private readingWrapEl!: HTMLDivElement;
  private previewViewEl!: HTMLDivElement;
  private sizerEl!: HTMLDivElement;
  private sourceWrapEl!: HTMLDivElement;
  private rawEditor: RawLeafEditor | null = null;
  private renderComponent: Component | null = null;
  private navState: CanonNavState = createInitialNavState();

  private lastKnownData = "";
  private renderSeq = 0;

  constructor(leaf: WorkspaceLeaf, host: LeafViewHost) {
    super(leaf);
    this.host = host;
    this.mode = host.settings.defaultViewMode;
  }

  getViewType(): string {
    return LEAF_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "Interleaf";
  }

  getIcon(): string {
    return "book-open";
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const baseName = this.file?.basename ?? "interleaf-study";
    const folderPath = this.file?.parent && !this.file.parent.isRoot() ? this.file.parent.path : "";

    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(this.mode === "reading" ? "Edit .leaf source" : "Reading view")
        .setIcon(this.mode === "reading" ? "pencil" : "book-open")
        .onClick(() => this.toggleViewMode()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Add annotation…")
        .setIcon("plus")
        .onClick(() => this.openAddArtifactModal("note")),
    );
    menu.addItem((item) =>
      item
        .setTitle("Format .leaf")
        .setIcon("wand-2")
        .onClick(() => void this.formatDocument()),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Order: Canonical (Gen–Rev)")
        .setIcon("arrow-up-down")
        .onClick(() => void this.orderDocument("canonical")),
    );
    menu.addItem((item) =>
      item
        .setTitle("Order: Chronological")
        .setIcon("calendar")
        .onClick(() => void this.orderDocument("chronological")),
    );
    menu.addItem((item) =>
      item
        .setTitle("Order: Recent first")
        .setIcon("clock")
        .onClick(() => void this.orderDocument("recent")),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Export to Markdown note")
        .setIcon("file-text")
        .onClick(() => void this.host.exportLeafFileToSingleMarkdown(this.getViewData(), baseName, folderPath)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Export to Obsidian folder")
        .setIcon("folder-output")
        .onClick(() => void this.host.exportLeafFileToObsidian(this.getViewData(), baseName, folderPath)),
    );

    const remote = this.host.getRemoteSyncState();
    if (remote.connected) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Pull from route.bible")
          .setIcon("cloud-download")
          .onClick(() => void this.host.pullRemoteLeaf()),
      );
      if (remote.mode === "two-way") {
        menu.addItem((item) =>
          item
            .setTitle("Sync with route.bible")
            .setIcon("refresh-cw")
            .onClick(() => void this.host.syncRemoteLeaf()),
        );
      }
    }
  }

  async onOpen(): Promise<void> {
    await super.onOpen();
    if (!this.actionsAdded) {
      this.actionsAdded = true;
      this.addAction("plus", "Add annotation", () => this.openAddArtifactModal("note"));
      this.modeActionEl = this.addAction(
        this.mode === "reading" ? "pencil" : "book-open",
        this.mode === "reading" ? "Edit .leaf source" : "Reading view",
        () => this.toggleViewMode(),
      );
    }

    this.contentEl.empty();
    this.contentEl.addClass("interleaf-view");

    // Standard Obsidian Reading View DOM hierarchy so user themes, typography,
    // callouts, tags, wikilinks, and Readable Line Length apply natively.
    this.readingWrapEl = this.contentEl.createDiv({ cls: "markdown-reading-view" });
    const readable = this.app.vault.getConfig?.("readableLineLength") !== false;
    this.previewViewEl = this.readingWrapEl.createDiv({
      cls: `markdown-preview-view markdown-rendered node-insert-event${readable ? " is-readable-line-width" : ""}`,
    });
    this.sizerEl = this.previewViewEl.createDiv({
      cls: "markdown-preview-sizer markdown-preview-section",
    });

    this.sourceWrapEl = this.contentEl.createDiv({ cls: "interleaf-source-host" });

    this.syncModeChrome();

    try {
      this.engine = await this.host.ensureEngine();
      this.renderActiveMode();
    } catch (err) {
      this.sizerEl.empty();
      this.sizerEl.createEl("pre", { text: err instanceof Error ? err.message : String(err) });
    }
  }

  async onClose(): Promise<void> {
    if (this.rawEditor) {
      this.data = this.rawEditor.getValue();
      this.lastKnownData = this.data;
    }
    this.unloadRenderComponent();
    this.rawEditor?.destroy();
    this.rawEditor = null;
    this.contentEl.empty();
    await super.onClose();
  }

  getViewData(): string {
    const raw = this.rawEditor ? this.rawEditor.getValue() : this.data;
    if (this.host.settings.formatOnSave && this.engine && raw.trim().length > 0) {
      try {
        const parsed = this.engine.parse(raw);
        if (!parsed.diagnostics.some((d) => d.severity === "error")) {
          const formatted = this.engine.format(raw);
          this.data = formatted;
          this.lastKnownData = formatted;
          if (this.rawEditor && this.rawEditor.getValue() !== formatted) {
            this.rawEditor.setValue(formatted);
          }
          return formatted;
        }
      } catch {
        // Never block save
      }
    }
    return raw;
  }

  setViewData(data: string, clear: boolean): void {
    const normalized = data ?? "";
    const isEcho = !clear && normalized === this.lastKnownData;
    this.data = normalized;
    this.lastKnownData = normalized;

    if (clear) {
      this.navState = createInitialNavState();
      this.unloadRenderComponent();
      this.rawEditor?.destroy();
      this.rawEditor = null;
    }

    if (isEcho) return;

    if (this.rawEditor) {
      this.rawEditor.setValue(normalized);
    }
    this.renderActiveMode();
  }

  clear(): void {
    this.data = "";
    this.lastKnownData = "";
    this.unloadRenderComponent();
    this.rawEditor?.destroy();
    this.rawEditor = null;
    this.sizerEl?.empty();
    this.sourceWrapEl?.empty();
  }

  toggleViewMode(): void {
    this.setViewMode(this.mode === "reading" ? "source" : "reading");
  }

  setViewMode(next: LeafViewMode): void {
    if (this.mode === next) return;
    if (this.rawEditor) {
      this.data = this.rawEditor.getValue();
      this.lastKnownData = this.data;
    }
    this.mode = next;
    this.syncModeChrome();
    this.renderActiveMode();
    if (this.mode === "source") {
      this.rawEditor?.focus();
    }
  }

  openAddArtifactModal(initialKind: StudyDraft["kind"] = "note", initialRef = ""): void {
    void this.host.ensureEngine().then((engine) => {
      this.engine = engine;
      new AddArtifactModal({
        app: this.app,
        engine,
        defaultVersion: this.host.settings.defaultVersion,
        initialKind,
        initialRef,
        onSubmit: async (draft) => {
          const result = applyStudyDraft(
            engine,
            this.getViewData(),
            draft,
            this.host.settings.actor,
          );
          if (!result.added) {
            new Notice("That annotation already exists in this .leaf file.");
            return;
          }
          this.commitDocumentMutation(result.source);
        },
      }).open();
    });
  }

  async formatDocument(): Promise<void> {
    try {
      const engine = await this.host.ensureEngine();
      this.engine = engine;
      const current = this.getViewData();
      const formatted = engine.format(current);
      if (formatted === current) {
        new Notice("Already canonically formatted.");
        return;
      }
      this.commitDocumentMutation(formatted);
    } catch (err) {
      new Notice(`Format failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async orderDocument(orderMode: OrderMode): Promise<void> {
    try {
      const engine = await this.host.ensureEngine();
      this.engine = engine;
      const current = this.getViewData();
      const ordered = engine.order(current, orderMode);
      if (ordered === current) {
        new Notice(`Already ordered (${orderMode}).`);
        return;
      }
      this.commitDocumentMutation(ordered);
    } catch (err) {
      new Notice(`Order failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private syncModeChrome(): void {
    if (this.readingWrapEl) this.readingWrapEl.hidden = this.mode !== "reading";
    if (this.sourceWrapEl) this.sourceWrapEl.hidden = this.mode !== "source";
    if (this.modeActionEl) {
      const isReading = this.mode === "reading";
      setIcon(this.modeActionEl, isReading ? "pencil" : "book-open");
      const tip = isReading ? "Edit .leaf source" : "Reading view";
      this.modeActionEl.setAttribute("aria-label", tip);
    }
  }

  private commitDocumentMutation(nextSource: string): void {
    this.data = nextSource;
    this.lastKnownData = nextSource;
    if (this.rawEditor) {
      this.rawEditor.setValue(nextSource);
    }
    this.requestSave();
    this.renderActiveMode();
  }

  private renderActiveMode(): void {
    if (!this.engine || !this.readingWrapEl) return;

    if (this.mode === "source") {
      this.ensureRawEditor();
      return;
    }

    if (this.rawEditor) {
      this.rawEditor.destroy();
      this.rawEditor = null;
    }
    void this.renderReadingView();
  }

  private ensureRawEditor(): void {
    if (this.rawEditor) {
      this.rawEditor.setValue(this.data);
      return;
    }
    this.sourceWrapEl.empty();
    const readable = this.app.vault.getConfig?.("readableLineLength") !== false;
    const showLineNumbers = Boolean(this.app.vault.getConfig?.("showLineNumber"));
    this.rawEditor = new RawLeafEditor({
      container: this.sourceWrapEl,
      initialValue: this.data,
      readableLineLength: readable,
      showLineNumbers,
      getEngine: () => this.engine,
      getActor: () => this.host.settings.actor,
      onChange: (next) => {
        this.data = next;
        this.lastKnownData = next;
        this.requestSave();
      },
    });
  }

  private unloadRenderComponent(): void {
    if (this.renderComponent) {
      this.renderComponent.unload();
      this.renderComponent = null;
    }
  }

  private async renderReadingView(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    const seq = ++this.renderSeq;
    const prevScroll = this.previewViewEl.scrollTop;

    this.unloadRenderComponent();
    const comp = new Component();
    comp.load();
    this.renderComponent = comp;

    const doc = engine.parse(this.data);
    await renderCanonPreview({
      app: this.app,
      engine,
      doc,
      container: this.sizerEl,
      sourcePath: this.file?.path ?? "",
      fallbackTitle: this.getDisplayText(),
      component: comp,
      navState: this.navState,
      onStateChange: () => void this.renderReadingView(),
      onVerifyLine: (line) => this.verifyLine(line),
      onAddAtRef: (ref, kind) => this.openAddArtifactModal(kind ?? "note", ref),
      onSwitchToSource: () => this.setViewMode("source"),
    });

    if (seq === this.renderSeq) {
      this.previewViewEl.scrollTop = prevScroll;
    }
  }

  private verifyLine(lineNum: number): void {
    if (!this.engine) return;
    const verifier = normalizeActorSetting(this.engine, this.host.settings.actor);
    const next = this.engine.applyMutation({
      op: "verifyLine",
      source: this.getViewData(),
      lineNum,
      verifier,
      date: todayIso(),
    });
    if (next !== this.getViewData()) {
      this.commitDocumentMutation(next);
      new Notice(`Verified as ${displayActor(verifier)}.`);
    }
  }
}
