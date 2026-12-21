import { App, Modal, Notice, Setting, TFile, normalizePath } from "obsidian";
import type {
  InterleafEngine,
  MarkStyle,
  XrefRel,
} from "../../../packages/interleaf/index.js";
import {
  MARK_STYLES,
  XREF_RELS,
  parseTagList,
  todayIso,
  type StudyDraft,
} from "./engine.js";

export interface CreateLeafModalOptions {
  readonly app: App;
  readonly folderPath: string;
  readonly onCreate: (path: string, title: string) => Promise<void>;
}

/**
 * Native Obsidian modal built 100% with Obsidian's `Setting` components (zero custom form CSS).
 */
export class CreateLeafModal extends Modal {
  private readonly opts: CreateLeafModalOptions;
  private fileName = "study";
  private docTitle = "";

  constructor(opts: CreateLeafModalOptions) {
    super(opts.app);
    this.opts = opts;
  }

  onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText("New .leaf file");
    contentEl.empty();

    let nameInputEl: HTMLInputElement | null = null;

    new Setting(contentEl)
      .setName("Filename")
      .setDesc(this.opts.folderPath ? `In ${this.opts.folderPath}/` : "In vault root")
      .addText((text) => {
        nameInputEl = text.inputEl;
        text
          .setPlaceholder("romans-8-study.leaf")
          .setValue(this.fileName)
          .onChange((v) => {
            this.fileName = v;
          });
      });

    new Setting(contentEl)
      .setName("Title")
      .setDesc("Optional study title")
      .addText((text) =>
        text.setPlaceholder("Romans 8 — Life in the Spirit").onChange((v) => {
          this.docTitle = v;
        }),
      );

    const submit = () => {
      const raw = this.fileName.trim();
      if (!raw) {
        new Notice("Enter a filename.");
        return;
      }
      const withExt = raw.toLowerCase().endsWith(".leaf") ? raw : `${raw}.leaf`;
      const fullPath = normalizePath(
        this.opts.folderPath ? `${this.opts.folderPath}/${withExt}` : withExt,
      );
      const title =
        this.docTitle.trim() ||
        withExt.replace(/\.leaf$/i, "").replace(/[-_]+/g, " ");
      void this.opts
        .onCreate(fullPath, title)
        .then(() => this.close())
        .catch((err) => {
          new Notice(err instanceof Error ? err.message : String(err));
        });
    };

    new Setting(contentEl)
      .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((btn) => btn.setButtonText("Create").setCta().onClick(submit));

    window.setTimeout(() => {
      nameInputEl?.focus();
      nameInputEl?.select();
    }, 10);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export interface AddArtifactModalOptions {
  readonly app: App;
  readonly engine: InterleafEngine;
  readonly defaultVersion: string;
  readonly targetFiles?: readonly TFile[];
  readonly initialFilePath?: string;
  readonly initialKind?: StudyDraft["kind"];
  readonly initialRef?: string;
  readonly onSubmit: (draft: StudyDraft, targetPath: string) => Promise<void>;
}

/**
 * Native Obsidian modal built 100% with `Setting` controls so inputs, dropdowns,
 * labels, and CTA buttons match Obsidian's own dialogs in every theme.
 */
export class AddArtifactModal extends Modal {
  private readonly opts: AddArtifactModalOptions;
  private kind: StudyDraft["kind"];
  private refValue: string;
  private targetFilePath: string;
  private noteText = "";
  private markStyle: MarkStyle = "gold";
  private markQuote = "";
  private markTr: string;
  private xrefTo = "";
  private xrefBidir = false;
  private xrefRel: XrefRel = "parallel";
  private readDate = todayIso();
  private readPlan = "";
  private tagsRaw = "";

  constructor(opts: AddArtifactModalOptions) {
    super(opts.app);
    this.opts = opts;
    this.kind = opts.initialKind ?? "note";
    this.refValue = opts.initialRef ?? "";
    this.markTr = opts.defaultVersion || "BSB";
    this.targetFilePath = opts.initialFilePath || opts.targetFiles?.[0]?.path || "study.leaf";
  }

  onOpen(): void {
    this.titleEl.setText("Add annotation");
    this.renderForm();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderForm(): void {
    const { contentEl } = this;
    contentEl.empty();

    if (this.opts.targetFiles !== undefined) {
      const targetSetting = new Setting(contentEl).setName("File");
      if (this.opts.targetFiles.length > 0) {
        targetSetting.addDropdown((dd) => {
          for (const f of this.opts.targetFiles ?? []) {
            dd.addOption(f.path, f.path);
          }
          dd.setValue(this.targetFilePath).onChange((v) => {
            this.targetFilePath = v;
          });
        });
      } else {
        targetSetting.addText((text) =>
          text
            .setPlaceholder("study.leaf")
            .setValue(this.targetFilePath)
            .onChange((v) => {
              this.targetFilePath = v.trim() || "study.leaf";
            }),
        );
      }
    }

    new Setting(contentEl).setName("Type").addDropdown((dd) =>
      dd
        .addOption("note", "Margin note")
        .addOption("mark", "Highlight (mark)")
        .addOption("xref", "Cross-reference")
        .addOption("read", "Reading log")
        .setValue(this.kind)
        .onChange((v) => {
          this.kind = v as StudyDraft["kind"];
          this.renderForm();
        }),
    );

    let refInputEl: HTMLInputElement | null = null;
    const refSetting = new Setting(contentEl).setName("Passage");
    const updateRefDesc = (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) {
        refSetting.setDesc("e.g. Romans 8:1-2 or PSA.23.6");
        return;
      }
      const parsed = this.opts.engine.parseRef(trimmed);
      refSetting.setDesc(
        parsed
          ? `${this.opts.engine.humanRefLabel(parsed.canonical)} (${parsed.canonical})`
          : "Unrecognized Scripture reference",
      );
    };
    updateRefDesc(this.refValue);
    refSetting.addText((text) => {
      refInputEl = text.inputEl;
      text
        .setPlaceholder("Romans 8:1-2")
        .setValue(this.refValue)
        .onChange((v) => {
          this.refValue = v;
          updateRefDesc(v);
        });
    });

    if (this.kind === "note") {
      new Setting(contentEl)
        .setName("Note")
        .setDesc("Supports - bullets and [[ROM.5.16]] links")
        .addTextArea((ta) => {
          ta.inputEl.rows = 4;
          ta.setPlaceholder("Write your note…")
            .setValue(this.noteText)
            .onChange((v) => {
              this.noteText = v;
            });
        });
      this.addTagsSetting(contentEl);
    } else if (this.kind === "mark") {
      new Setting(contentEl).setName("Color").addDropdown((dd) => {
        for (const s of MARK_STYLES) dd.addOption(s, s);
        dd.setValue(this.markStyle).onChange((v) => {
          this.markStyle = v as MarkStyle;
        });
      });

      new Setting(contentEl)
        .setName("Quoted phrase")
        .setDesc("Leave blank to mark the whole passage")
        .addText((text) =>
          text
            .setPlaceholder("loving devotion")
            .setValue(this.markQuote)
            .onChange((v) => {
              this.markQuote = v;
            }),
        );

      new Setting(contentEl).setName("Translation").addText((text) =>
        text
          .setPlaceholder("BSB")
          .setValue(this.markTr)
          .onChange((v) => {
            this.markTr = v;
          }),
      );
      this.addTagsSetting(contentEl);
    } else if (this.kind === "xref") {
      const toSetting = new Setting(contentEl).setName("Target passage");
      const updateToDesc = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) {
          toSetting.setDesc("e.g. Psalm 51:1");
          return;
        }
        const parsed = this.opts.engine.parseRef(trimmed);
        toSetting.setDesc(
          parsed
            ? `${this.opts.engine.humanRefLabel(parsed.canonical)} (${parsed.canonical})`
            : "Unrecognized Scripture reference",
        );
      };
      updateToDesc(this.xrefTo);
      toSetting.addText((text) =>
        text
          .setPlaceholder("Psalm 51:1")
          .setValue(this.xrefTo)
          .onChange((v) => {
            this.xrefTo = v;
            updateToDesc(v);
          }),
      );

      new Setting(contentEl).setName("Relation").addDropdown((dd) => {
        for (const r of XREF_RELS) dd.addOption(r, r);
        dd.setValue(this.xrefRel).onChange((v) => {
          this.xrefRel = v as XrefRel;
        });
      });

      new Setting(contentEl)
        .setName("Bidirectional")
        .setDesc("Link both ways (<->)")
        .addToggle((t) =>
          t.setValue(this.xrefBidir).onChange((v) => {
            this.xrefBidir = v;
          }),
        );
    } else {
      new Setting(contentEl).setName("Date").addText((text) =>
        text
          .setPlaceholder("YYYY-MM-DD")
          .setValue(this.readDate)
          .onChange((v) => {
            this.readDate = v;
          }),
      );
      new Setting(contentEl).setName("Plan").addText((text) =>
        text
          .setPlaceholder("Optional reading plan")
          .setValue(this.readPlan)
          .onChange((v) => {
            this.readPlan = v;
          }),
      );
    }

    new Setting(contentEl)
      .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((btn) =>
        btn
          .setButtonText("Save")
          .setCta()
          .onClick(() => {
            try {
              const draft = this.buildDraft();
              void this.opts
                .onSubmit(draft, this.targetFilePath)
                .then(() => this.close())
                .catch((err) => {
                  new Notice(err instanceof Error ? err.message : String(err));
                });
            } catch (err) {
              new Notice(err instanceof Error ? err.message : String(err));
            }
          }),
      );

    if (!this.refValue) {
      window.setTimeout(() => refInputEl?.focus(), 10);
    }
  }

  private addTagsSetting(containerEl: HTMLElement): void {
    new Setting(containerEl).setName("Tags").addText((text) =>
      text
        .setPlaceholder("#chesed #justification")
        .setValue(this.tagsRaw)
        .onChange((v) => {
          this.tagsRaw = v;
        }),
    );
  }

  private buildDraft(): StudyDraft {
    if (!this.refValue.trim()) throw new Error("Enter a Scripture reference.");
    const tags = parseTagList(this.opts.engine, this.tagsRaw);
    if (this.kind === "note") {
      if (!this.noteText.trim()) throw new Error("Enter a margin note.");
      return { kind: "note", ref: this.refValue, text: this.noteText, tags };
    }
    if (this.kind === "mark") {
      return {
        kind: "mark",
        ref: this.refValue,
        style: this.markStyle,
        quote: this.markQuote,
        tr: this.markTr,
        tags,
      };
    }
    if (this.kind === "xref") {
      if (!this.xrefTo.trim()) throw new Error("Enter a target reference.");
      return {
        kind: "xref",
        ref: this.refValue,
        targetRef: this.xrefTo,
        bidirectional: this.xrefBidir,
        rel: this.xrefRel,
      };
    }
    return {
      kind: "read",
      ref: this.refValue,
      date: this.readDate || todayIso(),
      plan: this.readPlan,
    };
  }
}
