import {
  App,
  Notice,
  PluginSettingTab,
  Setting,
  type Plugin,
  type SettingDefinitionItem,
} from "obsidian";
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
} from "./remote-sync-core.js";

export type LeafViewMode = "reading" | "source";

export interface InterleafSettings {
  actor: string;
  defaultViewMode: LeafViewMode;
  remoteSync: RemoteSyncConfig;
}

export const DEFAULT_SETTINGS: InterleafSettings = {
  actor: "human:reader",
  defaultViewMode: "reading",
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
  clearRemoteSyncBase(): Promise<void>;
}

export function mergeSettings(raw: unknown): InterleafSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SETTINGS, remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG } };
  }
  const rec = raw as Record<string, unknown>;
  const mode = rec.defaultViewMode;
  return {
    actor: typeof rec.actor === "string" && rec.actor.trim() ? rec.actor.trim() : DEFAULT_SETTINGS.actor,
    defaultViewMode: mode === "source" || mode === "raw" ? "source" : "reading",
    remoteSync: normalizeRemoteSyncConfig(rec.remoteSync),
  };
}

function formatSyncStatusLine(snap: RemoteSyncStateSnapshot): string {
  const modeLabel =
    snap.mode === "two-way" ? "Two-way" : snap.mode === "pull" ? "Pull only" : "Paused";
  const statusLabel =
    snap.phase === "live"
      ? "Live"
      : snap.phase === "pulling" || snap.phase === "pushing"
        ? "Syncing…"
        : snap.phase === "connecting"
          ? "Connecting…"
          : snap.phase === "reconnecting"
            ? "Reconnecting…"
            : snap.phase === "error"
              ? `Error: ${snap.lastError || "sync failed"}`
              : "Disconnected";
  const revPart = snap.rev > 0 ? ` · rev #${snap.rev}` : "";
  return `Signed in as ${snap.userName || "Personal"} · ${modeLabel} · ${statusLabel}${revPart}`;
}

function formatAccountDescription(snap: RemoteSyncStateSnapshot): string {
  if (snap.connected) return formatSyncStatusLine(snap);
  if (snap.lastError) return `Last error: ${snap.lastError}`;
  return "Sync your personal .leaf Durable Object with route.bible, Interleaf web, and iOS.";
}

export class InterleafSettingTab extends PluginSettingTab {
  private readonly host: InterleafSettingsHost;
  private cleanupAccountSub: (() => void) | null = null;
  private patDraft = "";

  constructor(app: App, plugin: InterleafSettingsHost) {
    super(app, plugin);
    this.host = plugin;
  }

  /**
   * Declarative settings API (Obsidian 1.13+) so every Interleaf option is indexed in
   * Obsidian's settings search; `display()` below remains as fallback for Obsidian 1.4–1.12.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const isConnected = () => this.host.getRemoteSyncState().connected;
    return [
      {
        name: "Author",
        desc: "Default `by` provenance stamped on new .leaf files and AI verifications.",
        aliases: ["actor", "blame", "provenance"],
        control: {
          type: "text",
          key: "actor",
          defaultValue: DEFAULT_SETTINGS.actor,
          placeholder: "human:dylan",
        },
      },
      {
        name: "Default view",
        desc: "Open .leaf files in Reading view or Source mode.",
        aliases: ["reading", "source", "mode"],
        control: {
          type: "dropdown",
          key: "defaultViewMode",
          defaultValue: DEFAULT_SETTINGS.defaultViewMode,
          options: {
            reading: "Reading view",
            source: "Source mode",
          },
        },
      },
      {
        type: "group",
        id: "remote-sync",
        heading: "Remote sync (route.bible)",
        items: [
          {
            id: "remote-account",
            name: "Account",
            desc: "Connect your route.bible account to sync your personal .leaf Durable Object.",
            aliases: ["sign in", "login", "oauth", "route.bible"],
            render: (setting) => this.renderAccountSetting(setting, () => this.update?.()),
          },
          {
            id: "remote-pat",
            name: "Personal access token",
            desc: "Optional `sv2.*` token (same token used by `interleaf login --token`).",
            aliases: ["token", "pat", "sv2"],
            visible: () => !isConnected(),
            render: (setting) => this.renderPatSetting(setting),
          },
          {
            name: "Sync mode",
            desc: "Two-way merges edits with route.bible via Rust 3-way sync; Pull only mirrors remote changes.",
            aliases: ["two-way", "pull", "mirror"],
            control: {
              type: "dropdown",
              key: "remoteSync.mode",
              defaultValue: DEFAULT_REMOTE_SYNC_CONFIG.mode,
              options: {
                "two-way": "Two-way live sync",
                pull: "Pull only (read mirror)",
                off: "Paused (manual only)",
              },
            },
          },
          {
            id: "remote-vault-path",
            name: "Synced .leaf file",
            desc: "Vault path linked to your remote Durable Object (e.g. study.leaf).",
            aliases: ["path", "study.leaf"],
            render: (setting) => this.renderVaultPathSetting(setting),
          },
          {
            name: "Sync server",
            desc: "Default is https://account.route.bible; change only for a self-hosted Interleaf Worker.",
            aliases: ["origin", "url", "worker"],
            control: {
              type: "text",
              key: "remoteSync.origin",
              defaultValue: DEFAULT_REMOTE_ORIGIN,
              placeholder: DEFAULT_REMOTE_ORIGIN,
            },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    switch (key) {
      case "actor":
        return this.host.settings.actor;
      case "defaultViewMode":
        return this.host.settings.defaultViewMode;
      case "remoteSync.mode":
        return this.host.settings.remoteSync.mode;
      case "remoteSync.origin":
        return this.host.settings.remoteSync.origin;
      default:
        return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const str = typeof value === "string" ? value : "";
    switch (key) {
      case "actor":
        await this.updateActor(str);
        return;
      case "defaultViewMode":
        this.host.settings.defaultViewMode = str === "source" ? "source" : "reading";
        await this.host.saveSettings();
        return;
      case "remoteSync.mode": {
        const nextMode: RemoteSyncMode = str === "two-way" || str === "pull" ? str : "off";
        this.host.settings.remoteSync.mode = nextMode;
        await this.host.saveSettings();
        this.host.restartRemoteSync();
        return;
      }
      case "remoteSync.origin": {
        const nextOrigin = normalizeRemoteOrigin(str);
        if (nextOrigin !== this.host.settings.remoteSync.origin) {
          this.host.settings.remoteSync.origin = nextOrigin;
          await this.host.saveSettings();
          if (this.host.settings.remoteSync.accessToken) this.host.restartRemoteSync();
        }
        return;
      }
    }
  }

  private async updateActor(value: string): Promise<void> {
    try {
      const engine = await this.host.ensureEngine();
      this.host.settings.actor = normalizeActorSetting(engine, value);
    } catch {
      this.host.settings.actor = value.trim() || DEFAULT_SETTINGS.actor;
    }
    await this.host.saveSettings();
  }

  private renderAccountSetting(setting: Setting, onAuthFlip: () => void): () => void {
    const snap = this.host.getRemoteSyncState();
    const rs = this.host.settings.remoteSync;
    const wasConnected = snap.connected;

    setting.setName(snap.connected ? "Account" : "Sign in with route.bible");
    setting.setDesc(formatAccountDescription(snap));

    if (snap.connected) {
      setting
        .addButton((btn) =>
          btn
            .setButtonText(rs.mode === "two-way" ? "Sync now" : "Pull now")
            .setCta()
            .onClick(async () => {
              btn.setDisabled(true);
              try {
                if (rs.mode === "two-way") await this.host.syncRemoteLeaf();
                else await this.host.pullRemoteLeaf();
              } finally {
                btn.setDisabled(false);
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
            }),
        );
    } else {
      setting.addButton((btn) =>
        btn
          .setButtonText("Sign in")
          .setCta()
          .onClick(() => void this.host.startRemoteOAuthSignIn()),
      );
    }

    let flipTimer: number | null = null;
    const unsub = this.host.subscribeRemoteSync((next) => {
      if (!setting.settingEl.isConnected) return;
      if (next.connected !== wasConnected) {
        if (flipTimer === null) {
          flipTimer = window.setTimeout(() => {
            flipTimer = null;
            if (setting.settingEl.isConnected) onAuthFlip();
          }, 0);
        }
        return;
      }
      setting.descEl.setText(formatAccountDescription(next));
    });

    return () => {
      unsub();
      if (flipTimer !== null) {
        window.clearTimeout(flipTimer);
        flipTimer = null;
      }
    };
  }

  private renderPatSetting(setting: Setting): void {
    setting
      .setName("Personal access token")
      .setDesc("Optional `sv2.*` token (same token used by `interleaf login --token`).")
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
            } else {
              new Notice(res.error || "Could not connect with token.");
            }
          } finally {
            btn.setDisabled(false);
          }
        }),
      );
  }

  private renderVaultPathSetting(setting: Setting): void {
    setting
      .setName("Synced .leaf file")
      .setDesc("Vault path linked to your remote Durable Object (e.g. study.leaf).")
      .addText((text) =>
        text
          .setPlaceholder("study.leaf")
          .setValue(this.host.settings.remoteSync.vaultPath)
          .onChange(async (value) => {
            const nextPath = normalizeSyncedVaultPath(value);
            if (nextPath !== this.host.settings.remoteSync.vaultPath) {
              this.host.settings.remoteSync.vaultPath = nextPath;
              this.host.settings.remoteSync.lastRev = 0;
              await this.host.clearRemoteSyncBase();
              await this.host.saveSettings();
            }
          }),
      )
      .addButton((btn) =>
        btn.setButtonText("Open").onClick(() => void this.host.openSyncedLeafFile()),
      );
  }

  hide(): void {
    this.cleanupAccountSub?.();
    this.cleanupAccountSub = null;
    this.patDraft = "";
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    this.cleanupAccountSub?.();
    this.cleanupAccountSub = null;

    const syncSnap = this.host.getRemoteSyncState();
    const rs = this.host.settings.remoteSync;

    new Setting(containerEl)
      .setName("Author")
      .setDesc("Default `by` provenance stamped on new .leaf files and AI verifications.")
      .addText((text) =>
        text
          .setPlaceholder("human:dylan")
          .setValue(this.host.settings.actor)
          .onChange(async (value) => this.updateActor(value)),
      );

    new Setting(containerEl)
      .setName("Default view")
      .setDesc("Open .leaf files in Reading view or Source mode.")
      .addDropdown((dd) =>
        dd
          .addOption("reading", "Reading view")
          .addOption("source", "Source mode")
          .setValue(this.host.settings.defaultViewMode)
          .onChange(async (value) => this.setControlValue("defaultViewMode", value)),
      );

    new Setting(containerEl).setName("Remote sync (route.bible)").setHeading();

    this.cleanupAccountSub = this.renderAccountSetting(new Setting(containerEl), () => this.display());

    if (!syncSnap.connected) {
      this.renderPatSetting(new Setting(containerEl));
    }

    new Setting(containerEl)
      .setName("Sync mode")
      .setDesc("Two-way merges edits with route.bible via Rust 3-way sync; Pull only mirrors remote changes.")
      .addDropdown((dd) =>
        dd
          .addOption("two-way", "Two-way live sync")
          .addOption("pull", "Pull only (read mirror)")
          .addOption("off", "Paused (manual only)")
          .setValue(rs.mode)
          .onChange(async (value) => this.setControlValue("remoteSync.mode", value)),
      );

    this.renderVaultPathSetting(new Setting(containerEl));

    new Setting(containerEl)
      .setName("Sync server")
      .setDesc("Default is https://account.route.bible; change only for a self-hosted Interleaf Worker.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_REMOTE_ORIGIN)
          .setValue(rs.origin)
          .onChange(async (value) => this.setControlValue("remoteSync.origin", value)),
      );
  }
}
