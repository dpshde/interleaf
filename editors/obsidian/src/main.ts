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
import { createNewLeafSource, loadSharedEngine } from "./engine.js";
import { createInitialNavState, renderCanonPreview } from "./canon-preview.js";
import { LEAF_VIEW_TYPE, LeafFileView, type LeafViewHost } from "./leaf-view.js";
import { RemoteSyncManager } from "./remote-sync.js";
import {
  normalizeSyncedVaultPath,
  type RemoteSyncConfig,
  type RemoteSyncStateSnapshot,
} from "./remote-sync-core.js";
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
      this.enginePromise = loadSharedEngine().catch((err) => {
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
      getPluginDir: () =>
        this.manifest.dir || `${this.app.vault.configDir}/plugins/${this.manifest.id}`,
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
      this.statusBarEl.addEventListener("click", () => void this.syncRemoteLeaf());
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
        await renderCanonPreview({
          app: this.app,
          engine,
          doc: engine.parse(source),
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

    for (const lang of ["interleaf", "leaf"] as const) {
      this.registerMarkdownCodeBlockProcessor(lang, (source, el, ctx) => {
        void renderCodeBlock(source, el, ctx);
      });
    }

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) =>
            item
              .setTitle("New .leaf file")
              .setIcon("book-open")
              .onClick(() => void this.createNewLeafFile(file.isRoot() ? "" : file.path)),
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
        void this.createNewLeafFile(folder);
      },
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

  async clearRemoteSyncBase(): Promise<void> {
    await this.remoteSync.clearBaseSource();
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

  private async createNewLeafFile(folderPath: string): Promise<void> {
    try {
      const engine = await this.ensureEngine();
      const prefix = folderPath ? `${normalizePath(folderPath)}/` : "";
      let filePath = normalizePath(`${prefix}Bible Study.leaf`);
      for (let i = 2; this.app.vault.getAbstractFileByPath(filePath); i++) {
        filePath = normalizePath(`${prefix}Bible Study ${i}.leaf`);
      }
      await this.ensureParentFolders(filePath);
      const title = filePath.split("/").pop()?.replace(/\.leaf$/i, "") || "Bible Study";
      const content = createNewLeafSource(engine, { title, actor: this.settings.actor });
      const created = await this.app.vault.create(filePath, content);
      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(created);
      if (leaf.view instanceof LeafFileView) {
        leaf.view.setViewMode("source");
      }
    } catch (err) {
      new Notice(`Could not create .leaf file: ${err instanceof Error ? err.message : String(err)}`);
    }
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
      snap.phase === "live"
        ? snap.mode === "pull"
          ? "Pull"
          : "Live"
        : snap.phase === "pulling" || snap.phase === "pushing"
          ? "Syncing…"
          : snap.phase === "connecting" || snap.phase === "reconnecting"
            ? "Reconnecting…"
            : snap.phase === "error"
              ? "Sync error"
              : "Paused";
    this.statusBarEl.setText(`Interleaf · ${stateText}`);
    const title = snap.lastError
      ? `Interleaf remote sync error: ${snap.lastError} (click to retry)`
      : `Interleaf synced with ${snap.origin} (${snap.vaultPath}, rev #${snap.rev}) — click to sync`;
    this.statusBarEl.setAttribute("aria-label", title);
    this.statusBarEl.setAttribute("title", title);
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
