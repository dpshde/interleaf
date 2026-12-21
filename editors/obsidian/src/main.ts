import {
  MarkdownRenderChild,
  Notice,
  Plugin,
  TFile,
  TFolder,
  normalizePath,
  type MarkdownPostProcessorContext,
  type WorkspaceLeaf,
} from "obsidian";
import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import {
  applyStudyDraft,
  createNewLeafSource,
  loadSharedEngine,
  normalizeActorSetting,
  todayIso,
} from "./engine.js";
import { LEAF_VIEW_TYPE, LeafFileView, type LeafViewHost } from "./leaf-view.js";
import { createInitialNavState, renderCanonPreview } from "./canon-preview.js";
import { AddArtifactModal, CreateLeafModal } from "./modals.js";
import {
  RemoteSyncManager,
  normalizeSyncedVaultPath,
  type RemoteSyncConfig,
  type RemoteSyncStateSnapshot,
} from "./remote-sync.js";
import {
  DEFAULT_SETTINGS,
  InterleafSettingTab,
  mergeSettings,
  type InterleafSettings,
} from "./settings.js";

export default class InterleafPlugin extends Plugin implements LeafViewHost {
  settings: InterleafSettings = { ...DEFAULT_SETTINGS };
  private enginePromise: Promise<InterleafEngine> | null = null;
  private remoteSync!: RemoteSyncManager;
  private statusBarEl: HTMLElement | null = null;

  ensureEngine(): Promise<InterleafEngine> {
    if (!this.enginePromise) {
      this.enginePromise = loadSharedEngine(this).catch((err) => {
        this.enginePromise = null;
        throw err;
      });
    }
    return this.enginePromise;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async onload(): Promise<void> {
    this.settings = mergeSettings(await this.loadData());
    this.remoteSync = new RemoteSyncManager({
      app: this.app,
      getRemoteSyncConfig: () => this.settings.remoteSync,
      updateRemoteSyncConfig: async (patch: Partial<RemoteSyncConfig>) => {
        this.settings.remoteSync = { ...this.settings.remoteSync, ...patch };
        await this.saveSettings();
      },
      ensureEngine: () => this.ensureEngine(),
      ensureParentFolders: (filePath) => this.ensureParentFolders(filePath),
    });

    this.addSettingTab(new InterleafSettingTab(this.app, this));

    this.registerView(LEAF_VIEW_TYPE, (leaf: WorkspaceLeaf) => new LeafFileView(leaf, this));
    this.registerExtensions(["leaf"], LEAF_VIEW_TYPE);

    if (typeof this.registerObsidianProtocolHandler === "function") {
      this.registerObsidianProtocolHandler("interleaf-auth", (params) => {
        void this.remoteSync.handleOAuthCallback(params);
      });
    }

    if (typeof this.addStatusBarItem === "function") {
      this.statusBarEl = this.addStatusBarItem();
      this.statusBarEl.addClass("interleaf-sync-status");
      this.statusBarEl.addEventListener("click", () => {
        void this.syncRemoteLeaf();
      });
    }
    this.remoteSync.subscribe((snap) => this.updateStatusBar(snap));
    this.updateStatusBar(this.remoteSync.getState());

    if (typeof this.app.vault.on === "function") {
      this.registerEvent(
        this.app.vault.on("modify", (file) => {
          if (file instanceof TFile && file.extension === "leaf") {
            this.remoteSync.handleVaultFileModified(file);
          }
        }),
      );
    }

    if (this.settings.remoteSync.accessToken && this.settings.remoteSync.mode !== "off") {
      this.remoteSync.start();
    }

    const renderCodeBlock = async (
      source: string,
      el: HTMLElement,
      ctx: MarkdownPostProcessorContext,
    ): Promise<void> => {
      el.empty();
      const child = new MarkdownRenderChild(el);
      ctx.addChild(child);
      try {
        const engine = await this.ensureEngine();
        const host = el.createDiv({ cls: "markdown-rendered interleaf-embed" });
        const doc = engine.parse(source);
        await renderCanonPreview({
          app: this.app,
          engine,
          doc,
          container: host,
          sourcePath: ctx.sourcePath,
          fallbackTitle: "",
          component: child,
          navState: createInitialNavState(),
          embedded: true,
        });
      } catch (err) {
        const pre = el.createEl("pre");
        pre.setText(source);
        pre.setAttribute(
          "title",
          err instanceof Error ? err.message : "Failed to initialize Interleaf WASM engine",
        );
      }
    };

    this.registerMarkdownCodeBlockProcessor("interleaf", (source, el, ctx) => {
      void renderCodeBlock(source, el, ctx);
    });
    this.registerMarkdownCodeBlockProcessor("leaf", (source, el, ctx) => {
      void renderCodeBlock(source, el, ctx);
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) =>
            item
              .setTitle("New .leaf file")
              .setIcon("book-open")
              .onClick(() => this.promptCreateLeafFile(file.isRoot() ? "" : file.path)),
          );
          return;
        }
        if (file instanceof TFile && file.extension === "leaf") {
          menu.addItem((item) =>
            item
              .setTitle("Export .leaf to Obsidian Markdown")
              .setIcon("folder-output")
              .onClick(async () => {
                const source = await this.app.vault.read(file);
                const folder = file.parent && !file.parent.isRoot() ? file.parent.path : "";
                await this.exportLeafFileToObsidian(source, file.basename, folder);
              }),
          );
          return;
        }
        if (file instanceof TFile && file.extension === "md") {
          menu.addItem((item) =>
            item
              .setTitle("Import Markdown note into .leaf")
              .setIcon("file-input")
              .onClick(() => void this.importMarkdownFileToLeaf(file)),
          );
        }
      }),
    );

    this.addCommand({
      id: "new-leaf-file",
      name: "Create new .leaf file",
      icon: "file-plus",
      callback: () => {
        const active = this.app.workspace.getActiveFile();
        const folder = active?.parent && !active.parent.isRoot() ? active.parent.path : "";
        this.promptCreateLeafFile(folder);
      },
    });

    this.addCommand({
      id: "add-artifact",
      name: "Add annotation to .leaf",
      icon: "plus",
      callback: () => void this.promptAddArtifact(),
    });

    this.addCommand({
      id: "toggle-view-mode",
      name: "Toggle .leaf Reading view / Source mode",
      icon: "book-open",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(LeafFileView);
        if (!view) return false;
        if (!checking) view.toggleViewMode();
        return true;
      },
    });

    this.addCommand({
      id: "format-leaf",
      name: "Format active .leaf file",
      icon: "wand-2",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(LeafFileView);
        if (!view) return false;
        if (!checking) void view.formatDocument();
        return true;
      },
    });

    this.addCommand({
      id: "import-markdown-to-leaf",
      name: "Import active Markdown note into .leaf",
      icon: "file-input",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.importMarkdownFileToLeaf(file);
        return true;
      },
    });

    this.addCommand({
      id: "export-leaf-to-obsidian",
      name: "Export active .leaf file to Obsidian Markdown",
      icon: "folder-output",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "leaf") return false;
        if (!checking) {
          void this.app.vault.read(file).then((source) => {
            const folder = file.parent && !file.parent.isRoot() ? file.parent.path : "";
            return this.exportLeafFileToObsidian(source, file.basename, folder);
          });
        }
        return true;
      },
    });

    this.addCommand({
      id: "pull-remote-leaf",
      name: "Pull .leaf from route.bible",
      icon: "cloud-download",
      callback: () => void this.pullRemoteLeaf(),
    });

    this.addCommand({
      id: "sync-remote-leaf",
      name: "Sync .leaf with route.bible",
      icon: "refresh-cw",
      callback: () => void this.syncRemoteLeaf(),
    });
  }

  onunload(): void {
    this.remoteSync?.destroy();
  }

  getRemoteSyncState(): RemoteSyncStateSnapshot {
    return this.remoteSync.getState();
  }

  subscribeRemoteSync(fn: (snap: RemoteSyncStateSnapshot) => void): () => void {
    return this.remoteSync.subscribe(fn);
  }

  async startRemoteOAuthSignIn(): Promise<void> {
    await this.remoteSync.startOAuthSignIn();
  }

  async connectRemoteWithToken(token: string): Promise<{ ok: boolean; error?: string }> {
    return this.remoteSync.connectWithToken(token);
  }

  async signOutRemote(): Promise<void> {
    await this.remoteSync.signOut();
  }

  async pullRemoteLeaf(): Promise<void> {
    await this.remoteSync.pullNow(false);
  }

  async syncRemoteLeaf(): Promise<void> {
    await this.remoteSync.syncNow(false);
  }

  restartRemoteSync(): void {
    this.remoteSync.restart();
  }

  async openSyncedLeafFile(): Promise<void> {
    const targetPath = normalizeSyncedVaultPath(this.settings.remoteSync.vaultPath);
    let existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (!(existing instanceof TFile)) {
      if (this.settings.remoteSync.accessToken) {
        await this.remoteSync.pullNow(true);
        existing = this.app.vault.getAbstractFileByPath(targetPath);
      }
      if (!(existing instanceof TFile)) {
        new Notice(`Synced file not found yet: ${targetPath}. Pull from route.bible first.`);
        return;
      }
    }
    await this.app.workspace.getLeaf(false).openFile(existing);
  }

  private updateStatusBar(snap: RemoteSyncStateSnapshot): void {
    if (!this.statusBarEl) return;
    if (!snap.connected || snap.mode === "off") {
      this.statusBarEl.setText("");
      this.statusBarEl.hidden = true;
      return;
    }
    this.statusBarEl.hidden = false;
    const stateText =
      snap.status === "live"
        ? snap.mode === "pull"
          ? "Pull"
          : "Live"
        : snap.status === "syncing"
          ? "Syncing…"
          : snap.status === "connecting" || snap.status === "reconnecting"
            ? "Reconnecting…"
            : snap.status === "error"
              ? "Sync error"
              : "Paused";
    this.statusBarEl.setText(`Interleaf · ${stateText}`);
    const title = snap.lastError
      ? `Interleaf remote sync error: ${snap.lastError} (click to retry)`
      : `Interleaf synced with ${snap.origin} (${snap.vaultPath}, rev #${snap.rev}) — click to sync`;
    this.statusBarEl.setAttribute("aria-label", title);
    this.statusBarEl.setAttribute("title", title);
  }

  private listLeafFiles(): TFile[] {
    return this.app.vault
      .getFiles()
      .filter((f) => f.extension === "leaf")
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  private promptCreateLeafFile(folderPath: string): void {
    new CreateLeafModal({
      app: this.app,
      folderPath,
      onCreate: async (filePath, title) => {
        const engine = await this.ensureEngine();
        const existing = this.app.vault.getAbstractFileByPath(filePath);
        if (existing) {
          throw new Error(`File already exists: ${filePath}`);
        }
        await this.ensureParentFolders(filePath);
        const content = createNewLeafSource(engine, {
          title,
          actor: this.settings.actor,
        });
        const created = await this.app.vault.create(filePath, content);
        await this.app.workspace.getLeaf(false).openFile(created);
      },
    }).open();
  }

  private async promptAddArtifact(): Promise<void> {
    const activeView = this.app.workspace.getActiveViewOfType(LeafFileView);
    if (activeView) {
      activeView.openAddArtifactModal("note");
      return;
    }

    const engine = await this.ensureEngine();
    const leafFiles = this.listLeafFiles();
    const initialPath =
      (this.settings.defaultLeafFile && normalizePath(this.settings.defaultLeafFile)) ||
      leafFiles[0]?.path ||
      "study.leaf";

    new AddArtifactModal({
      app: this.app,
      engine,
      defaultVersion: this.settings.defaultVersion,
      targetFiles: leafFiles,
      initialFilePath: initialPath,
      onSubmit: async (draft, chosenPath) => {
        const normPath = normalizePath(
          chosenPath.toLowerCase().endsWith(".leaf") ? chosenPath : `${chosenPath}.leaf`,
        );
        const existing = this.app.vault.getAbstractFileByPath(normPath);
        if (existing instanceof TFile) {
          let added = false;
          await this.app.vault.process(existing, (current) => {
            const res = applyStudyDraft(engine, current, draft, this.settings.actor);
            added = res.added;
            return res.source;
          });
          new Notice(
            added
              ? `Added ${draft.kind} to ${normPath}`
              : `That ${draft.kind} already exists in ${normPath}`,
          );
          return;
        }

        await this.ensureParentFolders(normPath);
        const base = createNewLeafSource(engine, {
          title: normPath.split("/").pop()?.replace(/\.leaf$/i, "") || "Bible Study",
          actor: this.settings.actor,
        });
        const res = applyStudyDraft(engine, base, draft, this.settings.actor);
        const created = await this.app.vault.create(normPath, res.source);
        new Notice(`Created ${created.path}`);
      },
    }).open();
  }

  private async importMarkdownFileToLeaf(mdFile: TFile): Promise<void> {
    try {
      const engine = await this.ensureEngine();
      const markdown = await this.app.vault.read(mdFile);
      const actor = normalizeActorSetting(engine, this.settings.actor);
      const imported = engine.importToLeaf(markdown, {
        format: "obsidian",
        filename: mdFile.name,
        by: actor,
        title: mdFile.basename,
        defaultTr: this.settings.defaultVersion || "BSB",
      });
      const total =
        imported.importedMarks +
        imported.importedNotes +
        imported.importedXrefs +
        imported.importedReads;
      if (total === 0) {
        new Notice(`No Bible references found to import in ${mdFile.name}.`);
        return;
      }

      const folder = mdFile.parent && !mdFile.parent.isRoot() ? `${mdFile.parent.path}/` : "";
      const outPath = normalizePath(`${folder}${mdFile.basename}.leaf`);
      const existing = this.app.vault.getAbstractFileByPath(outPath);

      if (existing instanceof TFile) {
        await this.app.vault.process(existing, (current) => {
          const combined = engine.combine(
            [
              { name: existing.name, source: current },
              { name: mdFile.name, source: imported.source },
            ],
            { by: actor, date: todayIso(), dedupe: true },
          );
          return combined.source;
        });
        await this.app.workspace.getLeaf(false).openFile(existing);
        new Notice(`Merged ${total} annotations into ${outPath}`);
        return;
      }

      const created = await this.app.vault.create(outPath, engine.format(imported.source));
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`Imported ${total} annotations into ${created.path}`);
    } catch (err) {
      new Notice(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async exportLeafFileToObsidian(
    source: string,
    baseName: string,
    folderPath: string,
  ): Promise<void> {
    try {
      const engine = await this.ensureEngine();
      const exported = engine.exportObsidian(source, { wikilinks: true, includeFrontmatter: true });
      if (exported.files.length === 0) {
        new Notice("Nothing to export in this .leaf file.");
        return;
      }
      const rootDir = normalizePath(
        folderPath ? `${folderPath}/${baseName}-obsidian` : `${baseName}-obsidian`,
      );
      for (const file of exported.files) {
        const destPath = normalizePath(`${rootDir}/${file.path}`);
        await this.ensureParentFolders(destPath);
        const existing = this.app.vault.getAbstractFileByPath(destPath);
        if (existing instanceof TFile) {
          await this.app.vault.modify(existing, file.content);
        } else {
          await this.app.vault.create(destPath, file.content);
        }
      }
      new Notice(`Exported ${exported.files.length} notes to ${rootDir}/`);
    } catch (err) {
      new Notice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async exportLeafFileToSingleMarkdown(
    source: string,
    baseName: string,
    folderPath: string,
  ): Promise<void> {
    try {
      const engine = await this.ensureEngine();
      const md = engine.exportMarkdown(source, { wikilinks: true, includeFrontmatter: true });
      const destPath = normalizePath(
        folderPath ? `${folderPath}/${baseName}.md` : `${baseName}.md`,
      );
      await this.ensureParentFolders(destPath);
      const existing = this.app.vault.getAbstractFileByPath(destPath);
      let file: TFile;
      if (existing instanceof TFile) {
        await this.app.vault.modify(existing, md);
        file = existing;
      } else {
        file = await this.app.vault.create(destPath, md);
      }
      await this.app.workspace.getLeaf(true).openFile(file);
    } catch (err) {
      new Notice(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const parts = normalizePath(filePath).split("/");
    parts.pop();
    let cur = "";
    for (const part of parts) {
      if (!part) continue;
      cur = cur ? `${cur}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        try {
          await this.app.vault.createFolder(cur);
        } catch {
          // Folder may already exist
        }
      }
    }
  }
}
