import { Plugin, TextFileView, WorkspaceLeaf, setIcon, Notice } from "obsidian";
import { createInterleafSync, type InterleafEngine } from "../../../packages/interleaf/index.js";
import {
  INTERLEAF_PASSAGE_TAG,
  defineInterleafPassage,
} from "../../../packages/interleaf-embed/core.js";

const LEAF_VIEW_TYPE = "interleaf-leaf-view";

async function loadSharedEngine(plugin: InterleafPlugin): Promise<InterleafEngine> {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Interleaf plugin directory is unavailable.");
  }
  const wasmPath = `${dir}/interleaf_wasm.wasm`;
  const raw = await plugin.app.vault.adapter.readBinary(wasmPath);
  const engine = createInterleafSync(raw);
  defineInterleafPassage({ engine });
  return engine;
}

class LeafFileView extends TextFileView {
  private enginePromise: Promise<InterleafEngine>;
  private mode: "preview" | "raw" = "preview";
  private toolbarEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private modeBtn!: HTMLButtonElement;
  private formatBtn!: HTMLButtonElement;
  private textareaEl: HTMLTextAreaElement | null = null;
  private diagTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(leaf: WorkspaceLeaf, enginePromise: Promise<InterleafEngine>) {
    super(leaf);
    this.enginePromise = enginePromise;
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

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("interleaf-view");

    this.toolbarEl = this.contentEl.createDiv({ cls: "interleaf-toolbar" });
    const actionsEl = this.toolbarEl.createDiv({ cls: "interleaf-toolbar-actions" });

    this.modeBtn = actionsEl.createEl("button", {
      cls: "interleaf-icon-btn",
      attr: { "aria-label": "Toggle Raw / Preview", title: "Toggle Raw / Preview" },
    });
    setIcon(this.modeBtn, "code");
    this.modeBtn.addEventListener("click", () => {
      this.mode = this.mode === "preview" ? "raw" : "preview";
      setIcon(this.modeBtn, this.mode === "preview" ? "code" : "eye");
      void this.renderBody();
    });

    this.formatBtn = actionsEl.createEl("button", {
      cls: "interleaf-icon-btn",
      attr: { "aria-label": "Format .leaf", title: "Format .leaf" },
    });
    setIcon(this.formatBtn, "wand-2");
    this.formatBtn.addEventListener("click", () => void this.formatDocument());

    this.statusEl = this.toolbarEl.createDiv({ cls: "interleaf-status" });
    this.bodyEl = this.contentEl.createDiv({ cls: "interleaf-body" });
  }

  async onClose(): Promise<void> {
    if (this.diagTimer) {
      clearTimeout(this.diagTimer);
      this.diagTimer = null;
    }
    this.contentEl.empty();
  }

  getViewData(): string {
    return this.textareaEl ? this.textareaEl.value : this.data;
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;
    if (clear) {
      this.textareaEl = null;
    }
    if (this.mode === "raw" && this.textareaEl) {
      if (this.textareaEl.value !== data) {
        this.textareaEl.value = data;
      }
      this.scheduleDiagnostics(data);
      return;
    }
    void this.renderBody();
  }

  clear(): void {
    this.data = "";
    this.textareaEl = null;
    this.bodyEl?.empty();
    if (this.statusEl) this.statusEl.setText("");
  }

  private async formatDocument(): Promise<void> {
    try {
      const engine = await this.enginePromise;
      const current = this.getViewData();
      const formatted = engine.format(current);
      if (formatted === current) return;
      this.data = formatted;
      if (this.textareaEl) this.textareaEl.value = formatted;
      this.requestSave();
      await this.updateDiagnostics(formatted);
      if (this.mode === "preview") {
        await this.renderBody();
      }
    } catch (err) {
      new Notice(`Interleaf format failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private scheduleDiagnostics(source: string): void {
    if (this.diagTimer) clearTimeout(this.diagTimer);
    this.diagTimer = setTimeout(() => {
      this.diagTimer = null;
      void this.updateDiagnostics(source);
    }, 120);
  }

  private async updateDiagnostics(source: string): Promise<void> {
    if (!this.statusEl) return;
    try {
      const engine = await this.enginePromise;
      const parsed = engine.parse(source);
      const errors = parsed.diagnostics.filter((d) => d.severity === "error");
      const warnings = parsed.diagnostics.filter((d) => d.severity === "warning");
      this.statusEl.removeClass("is-error", "is-warning");
      if (errors.length > 0) {
        const first = errors[0];
        this.statusEl.addClass("is-error");
        this.statusEl.setText(`${errors.length} err · L${first.line} ${first.code}: ${first.message}`);
      } else if (warnings.length > 0) {
        const first = warnings[0];
        this.statusEl.addClass("is-warning");
        this.statusEl.setText(`${warnings.length} warn · L${first.line} ${first.code}: ${first.message}`);
      } else {
        this.statusEl.setText("");
      }
    } catch (err) {
      this.statusEl.addClass("is-error");
      this.statusEl.setText(err instanceof Error ? err.message : String(err));
    }
  }

  private async renderBody(): Promise<void> {
    if (!this.bodyEl) return;
    this.bodyEl.empty();
    this.textareaEl = null;

    if (this.mode === "raw") {
      const ta = this.bodyEl.createEl("textarea", {
        cls: "interleaf-raw-editor",
        attr: { spellcheck: "false", "aria-label": "Raw .leaf source" },
      });
      ta.value = this.data;
      ta.addEventListener("input", () => {
        this.data = ta.value;
        this.requestSave();
        this.scheduleDiagnostics(this.data);
      });
      this.textareaEl = ta;
      void this.updateDiagnostics(this.data);
      return;
    }

    try {
      await this.enginePromise;
      const el = this.bodyEl.createEl(INTERLEAF_PASSAGE_TAG, {
        cls: "interleaf-passage-host",
      });
      el.setAttribute("editable", "false");
      el.textContent = this.data;
      void this.updateDiagnostics(this.data);
    } catch (err) {
      const pre = this.bodyEl.createEl("pre", { cls: "interleaf-fallback" });
      pre.setText(this.data);
      this.statusEl.addClass("is-error");
      this.statusEl.setText(err instanceof Error ? err.message : String(err));
    }
  }
}

export default class InterleafPlugin extends Plugin {
  private enginePromise: Promise<InterleafEngine> | null = null;

  private ensureEngine(): Promise<InterleafEngine> {
    if (!this.enginePromise) {
      this.enginePromise = loadSharedEngine(this);
    }
    return this.enginePromise;
  }

  async onload(): Promise<void> {
    const enginePromise = this.ensureEngine();

    this.registerView(LEAF_VIEW_TYPE, (leaf) => new LeafFileView(leaf, enginePromise));
    this.registerExtensions(["leaf"], LEAF_VIEW_TYPE);

    const renderCodeBlock = async (source: string, el: HTMLElement): Promise<void> => {
      el.empty();
      try {
        await enginePromise;
        const passage = el.createEl(INTERLEAF_PASSAGE_TAG, {
          cls: "interleaf-passage-host",
        });
        passage.textContent = source;
      } catch (err) {
        const pre = el.createEl("pre", { cls: "interleaf-fallback" });
        pre.setText(source);
        pre.setAttribute(
          "title",
          err instanceof Error ? err.message : "Failed to initialize Interleaf WASM engine",
        );
      }
    };

    this.registerMarkdownCodeBlockProcessor("interleaf", (source, el) => {
      void renderCodeBlock(source, el);
    });
    this.registerMarkdownCodeBlockProcessor("leaf", (source, el) => {
      void renderCodeBlock(source, el);
    });
  }
}
