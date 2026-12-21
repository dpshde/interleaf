import { App, Notice, PluginSettingTab, Setting, type Plugin } from "obsidian";
import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import { normalizeActorSetting } from "./engine.js";
import {
  DEFAULT_REMOTE_ORIGIN,
  DEFAULT_REMOTE_SYNC_CONFIG,
  normalizeRemoteOrigin,
  normalizeRemoteSyncConfig,
  normalizeSyncedVaultPath,
  type RemoteSyncConfig,
  type RemoteSyncMode,
  type RemoteSyncStateSnapshot,
} from "./remote-sync.js";

export type LeafViewMode = "reading" | "source";

export interface InterleafSettings {
  actor: string;
  defaultVersion: string;
  defaultLeafFile: string;
  defaultViewMode: LeafViewMode;
  formatOnSave: boolean;
  remoteSync: RemoteSyncConfig;
}

export const DEFAULT_SETTINGS: InterleafSettings = {
  actor: "human:reader",
  defaultVersion: "BSB",
  defaultLeafFile: "",
  defaultViewMode: "reading",
  formatOnSave: false,
  remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
};

export interface InterleafSettingsHost extends Plugin {
  settings: InterleafSettings;
  ensureEngine(): Promise<InterleafEngine>;
  saveSettings(): Promise<void>;
  getRemoteSyncState(): RemoteSyncStateSnapshot;
  subscribeRemoteSync(fn: (snap: RemoteSyncStateSnapshot) => void): () => void;
  startRemoteOAuthSignIn(): Promise<void>;
  connectRemoteWithToken(token: string): Promise<{ ok: boolean; error?: string }>;
  signOutRemote(): Promise<void>;
  pullRemoteLeaf(): Promise<void>;
  syncRemoteLeaf(): Promise<void>;
  openSyncedLeafFile(): Promise<void>;
  restartRemoteSync(): void;
}

export function mergeSettings(raw: unknown): InterleafSettings {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_SETTINGS,
      remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
    };
  }
  const rec = raw as Record<string, unknown>;
  const mode = rec.defaultViewMode;
  return {
    actor: typeof rec.actor === "string" && rec.actor.trim() ? rec.actor.trim() : DEFAULT_SETTINGS.actor,
    defaultVersion:
      typeof rec.defaultVersion === "string" && rec.defaultVersion.trim()
        ? rec.defaultVersion.trim().toUpperCase()
        : DEFAULT_SETTINGS.defaultVersion,
    defaultLeafFile: typeof rec.defaultLeafFile === "string" ? rec.defaultLeafFile.trim() : "",
    defaultViewMode: mode === "source" || mode === "raw" ? "source" : "reading",
    formatOnSave: Boolean(rec.formatOnSave),
    remoteSync: normalizeRemoteSyncConfig(rec.remoteSync),
  };
}

function formatSyncStatusLine(snap: RemoteSyncStateSnapshot): string {
  const modeLabel =
    snap.mode === "two-way" ? "Two-way" : snap.mode === "pull" ? "Pull only" : "Paused";
  const statusLabel =
    snap.status === "live"
      ? "Live"
      : snap.status === "syncing"
        ? "Syncing…"
        : snap.status === "connecting"
          ? "Connecting…"
          : snap.status === "reconnecting"
            ? "Reconnecting…"
            : snap.status === "error"
              ? `Error: ${snap.lastError || "sync failed"}`
              : "Disconnected";
  const revPart = snap.rev > 0 ? ` · rev #${snap.rev}` : "";
  return `Signed in as ${snap.userName || "Personal"} · ${modeLabel} · ${statusLabel}${revPart}`;
}

export class InterleafSettingTab extends PluginSettingTab {
  private readonly host: InterleafSettingsHost;
  private unsubscribeSync: (() => void) | null = null;
  private patDraft = "";

  constructor(app: App, plugin: InterleafSettingsHost) {
    super(app, plugin);
    this.host = plugin;
  }

  hide(): void {
    this.unsubscribeSync?.();
    this.unsubscribeSync = null;
    this.patDraft = "";
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    this.unsubscribeSync?.();
    this.unsubscribeSync = this.host.subscribeRemoteSync(() => {
      // Refresh live status text without disturbing typed inputs if still connected
      if (this.containerEl.isConnected && !this.patDraft) {
        this.display();
      }
    });

    new Setting(containerEl)
      .setName("Author")
      .setDesc("Default `by` provenance stamped on new .leaf files, annotations, and verifications.")
      .addText((text) =>
        text
          .setPlaceholder("human:dylan")
          .setValue(this.host.settings.actor)
          .onChange(async (value) => {
            try {
              const engine = await this.host.ensureEngine();
              this.host.settings.actor = normalizeActorSetting(engine, value);
            } catch {
              this.host.settings.actor = value.trim() || DEFAULT_SETTINGS.actor;
            }
            await this.host.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default translation tag")
      .setDesc("Optional `[tr ...]` code stamped on new quoted highlights (e.g. BSB, ESV, KJV).")
      .addText((text) =>
        text
          .setPlaceholder("BSB")
          .setValue(this.host.settings.defaultVersion)
          .onChange(async (value) => {
            this.host.settings.defaultVersion = value.trim().toUpperCase() || DEFAULT_SETTINGS.defaultVersion;
            await this.host.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default .leaf file")
      .setDesc("Vault path used when adding an annotation from a Markdown note (e.g. study.leaf).")
      .addText((text) =>
        text
          .setPlaceholder("study.leaf")
          .setValue(this.host.settings.defaultLeafFile)
          .onChange(async (value) => {
            this.host.settings.defaultLeafFile = value.trim();
            await this.host.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default view")
      .setDesc("Open .leaf files in Reading view or Source mode.")
      .addDropdown((dd) =>
        dd
          .addOption("reading", "Reading view")
          .addOption("source", "Source mode")
          .setValue(this.host.settings.defaultViewMode)
          .onChange(async (value) => {
            this.host.settings.defaultViewMode = value === "source" ? "source" : "reading";
            await this.host.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Format on save")
      .setDesc("Canonically format valid .leaf files when saving from Source mode.")
      .addToggle((toggle) =>
        toggle.setValue(this.host.settings.formatOnSave).onChange(async (value) => {
          this.host.settings.formatOnSave = value;
          await this.host.saveSettings();
        }),
      );

    // --- Remote sync (route.bible / Interleaf UserLeafDO) ---
    new Setting(containerEl).setName("Remote sync (route.bible)").setHeading();

    const syncSnap = this.host.getRemoteSyncState();
    const rs = this.host.settings.remoteSync;

    if (syncSnap.connected) {
      new Setting(containerEl)
        .setName("Account")
        .setDesc(formatSyncStatusLine(syncSnap))
        .addButton((btn) =>
          btn
            .setButtonText(rs.mode === "two-way" ? "Sync now" : "Pull now")
            .setCta()
            .onClick(async () => {
              btn.setDisabled(true);
              try {
                if (rs.mode === "two-way") {
                  await this.host.syncRemoteLeaf();
                } else {
                  await this.host.pullRemoteLeaf();
                }
              } finally {
                btn.setDisabled(false);
                this.display();
              }
            }),
        )
        .addButton((btn) =>
          btn
            .setButtonText("Sign out")
            .setWarning()
            .onClick(async () => {
              await this.host.signOutRemote();
              new Notice("Disconnected from route.bible remote sync. Local .leaf file kept.");
              this.display();
            }),
        );
    } else {
      new Setting(containerEl)
        .setName("Sign in with route.bible")
        .setDesc(
          syncSnap.lastError
            ? `Last error: ${syncSnap.lastError}`
            : "Sync your personal .leaf Durable Object with route.bible, Interleaf web, and iOS.",
        )
        .addButton((btn) =>
          btn
            .setButtonText("Sign in")
            .setCta()
            .onClick(() => void this.host.startRemoteOAuthSignIn()),
        );

      new Setting(containerEl)
        .setName("Or connect with Personal Access Token")
        .setDesc("Paste an `sv2.*` token from your account page (same token used by `leaf login --token`).")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("sv2.<user>.<secret>")
            .setValue(this.patDraft)
            .onChange((value) => {
              this.patDraft = value.trim();
            });
        })
        .addButton((btn) =>
          btn.setButtonText("Connect").onClick(async () => {
            if (!this.patDraft) {
              new Notice("Paste an sv2.* token first.");
              return;
            }
            btn.setDisabled(true);
            try {
              const res = await this.host.connectRemoteWithToken(this.patDraft);
              if (res.ok) {
                this.patDraft = "";
                new Notice(`Connected to ${this.host.settings.remoteSync.origin}`);
                this.display();
              } else {
                new Notice(res.error || "Could not connect with token.");
              }
            } finally {
              btn.setDisabled(false);
            }
          }),
        );
    }

    new Setting(containerEl)
      .setName("Sync mode")
      .setDesc("Two-way merges Obsidian and route.bible via Rust 3-way sync; Pull only mirrors remote changes.")
      .addDropdown((dd) =>
        dd
          .addOption("two-way", "Two-way live sync")
          .addOption("pull", "Pull only (read mirror)")
          .addOption("off", "Paused (manual only)")
          .setValue(rs.mode)
          .onChange(async (value) => {
            const nextMode: RemoteSyncMode =
              value === "two-way" || value === "pull" ? value : "off";
            this.host.settings.remoteSync.mode = nextMode;
            await this.host.saveSettings();
            this.host.restartRemoteSync();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName("Synced .leaf file")
      .setDesc("Vault path linked to your remote Durable Object (e.g. study.leaf).")
      .addText((text) =>
        text
          .setPlaceholder("study.leaf")
          .setValue(rs.vaultPath)
          .onChange(async (value) => {
            const nextPath = normalizeSyncedVaultPath(value);
            if (nextPath !== this.host.settings.remoteSync.vaultPath) {
              this.host.settings.remoteSync.vaultPath = nextPath;
              this.host.settings.remoteSync.lastBaseSource = null;
              await this.host.saveSettings();
            }
          }),
      )
      .addButton((btn) =>
        btn.setButtonText("Open").onClick(() => void this.host.openSyncedLeafFile()),
      );

    new Setting(containerEl)
      .setName("Sync server")
      .setDesc("Default is https://account.route.bible; change only for a self-hosted Interleaf Worker.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_REMOTE_ORIGIN)
          .setValue(rs.origin)
          .onChange(async (value) => {
            const nextOrigin = normalizeRemoteOrigin(value);
            if (nextOrigin !== this.host.settings.remoteSync.origin) {
              this.host.settings.remoteSync.origin = nextOrigin;
              await this.host.saveSettings();
              if (this.host.settings.remoteSync.accessToken) {
                this.host.restartRemoteSync();
              }
            }
          }),
      );
  }
}
