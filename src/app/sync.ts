import { Command } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CompleteGitHubOAuth,
  ConnectGitHubOAuthRepo,
  ConnectGitHubToken,
  ConnectRouteBibleAccount,
  DisconnectColdBackup,
  EnableColdBackupOAuthRepo,
  EnableColdBackupToken,
  FetchGitHubCommitDiff,
  LinkObsidianFolder,
  LoadStudyTools,
  PullGitHubStudy,
  PushGitHubStudy,
  RestoreGitHubCommit,
  RunColdBackupAction,
  SendAccountEdit,
  SignOutRouteBible,
  StartGitHubOAuth,
  StartRouteBibleSignIn,
  supportsLocalFolderSync,
  SyncObsidianFolder,
  UnlinkObsidianFolder,
} from "../storage";
import { parseRef } from "../core/bible";
import { computeLayersSignature, sanitizeLayerFilename } from "../core/github-sync";
import { hasSemanticLeafChanges, orderDocument, resolveCommitMessage } from "../core/workspace";
import { parseDocument } from "../core/parser";
import { PRESETS } from "../core/presets";
import type { StudyTools } from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  type AppCmd,
  type AppHandlerMap,
  appendCommitIfChanged,
  type GitHubSyncStatus,
  I,
  icon,
  isGitHubConnected,
  layersSignature,
  mapObsidianOutcome,
  mapSyncOutcome,
  type Model,
  Msg,
  nextSyncStatusAfterEdit,
  persistCmd,
  persistSourceCmds,
  renderRefLink,
} from "./def";

function formatCommitTime(timestampSec: number): string {
  try {
    return new Date(timestampSec * 1000).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return String(timestampSec);
  }
}

let lastBackgroundPullAt = 0;

function formatSyncTimeAgo(tsMs: number | null): string {
  if (!tsMs) return "just now";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 15) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function renderLeafDiffBox(
  h: Html.H<Msg>,
  tools: StudyTools | null,
  diffData: ReturnType<StudyTools["summarizeDiff"]>,
  keyPrefix: string,
  emptyText: string,
) {
  return h.div.class("leaf-diff-box").children(
    ...(diffData.hunks.length === 0
      ? [h.div.class("leaf-diff-empty").children(emptyText)]
      : diffData.hunks.flatMap((hunk, hi) => [
          h.div.key(`${keyPrefix}h:${hi}`).class("leaf-diff-hunk").children(hunk.header),
          ...hunk.lines.map((dl, li) => {
            const segs = tools ? tools.styleLeafDiffLine(dl) : [];
            return h.div
              .key(`${keyPrefix}l:${hi}:${li}`)
              .class(
                "leaf-diff-row",
                dl.kind === "add" ? "is-add" : dl.kind === "del" ? "is-del" : "is-ctx",
              )
              .children(
                h.span.class("leaf-diff-num").children(dl.oldLine !== null ? String(dl.oldLine) : ""),
                h.span.class("leaf-diff-num").children(dl.newLine !== null ? String(dl.newLine) : ""),
                h.span.class("leaf-diff-sign").children(dl.kind === "add" ? "+" : dl.kind === "del" ? "−" : " "),
                h.span.class("leaf-diff-code").children(
                  ...(segs.length > 0
                    ? segs.map((seg, si) => {
                        if (seg.tokenKind === "anchor" && seg.text.startsWith("@")) {
                          const parsedAnchor = parseRef(seg.text.slice(1));
                          if (parsedAnchor) {
                            return renderRefLink(
                              h,
                              `${keyPrefix}s:${si}`,
                              parsedAnchor.canonical,
                              seg.text,
                              `tok-anchor tok-anchor-link${seg.changed ? " leaf-diff-inline" : ""}`,
                            );
                          }
                        }
                        if (seg.tokenKind === "ref") {
                          const parsedRef = parseRef(seg.text);
                          if (parsedRef) {
                            return renderRefLink(
                              h,
                              `${keyPrefix}s:${si}`,
                              parsedRef.canonical,
                              seg.text,
                              `tok-ref tok-ref-link${seg.changed ? " leaf-diff-inline" : ""}`,
                            );
                          }
                        }
                        return h.span
                          .key(`${keyPrefix}s:${si}`)
                          .class(
                            seg.tokenKind !== "plain" ? `tok-${seg.tokenKind}` : "",
                            seg.changed && "leaf-diff-inline",
                          )
                          .children(seg.text);
                      })
                    : [h.text(" ")]),
                ),
              );
          }),
        ])),
  );
}

export type SyncMsgTag = "ObsidianLinkFolder" | "ObsidianSyncNow" | "ObsidianUnlinkFolder" | "ObsidianSyncDone" | "ToggleGitHubSection" | "ToggleExportsSection" | "ColdBackupAction" | "ColdBackupDisconnect" | "ColdBackupDone" | "AccountStartSignIn" | "AccountSignInFailed" | "AccountSignOut" | "AccountEventReceived" | "CommitDraftInput" | "ToggleCommitDiff" | "SaveCommitSnapshot" | "RestoreCommit" | "OpenSyncPanel" | "VaultHydrated" | "GitHubStartOAuth" | "GitHubOAuthFailed" | "GitHubOAuthCompleted" | "GitHubToggleTokenForm" | "GitHubRepoDraftInput" | "GitHubBranchDraftInput" | "GitHubPathDraftInput" | "GitHubTokenDraftInput" | "GitHubPickRepo" | "GitHubConnectSubmit" | "GitHubSyncNow" | "GitHubBackgroundPull" | "GitHubPushDebounceFired" | "GitHubSyncDone" | "ToggleRemoteCommitDiff" | "RemoteCommitDiffLoaded" | "RestoreRemoteCommit" | "RemoteCommitRestored";

export const syncHandlers: AppHandlerMap<SyncMsgTag> = {
  ObsidianLinkFolder: ($) =>
    $.evolve({ openPanel: "script", scriptTab: "history", obsSyncing: true, obsError: null }).run(
      LinkObsidianFolder.make({ localSource: $.model.source }).pipe(
        Command.map(mapObsidianOutcome),
      ),
    ),
  ObsidianSyncNow: ($) =>
    $.evolve({ openPanel: "script", scriptTab: "history", obsSyncing: true, obsError: null }).run(
      SyncObsidianFolder.make({ localSource: $.model.source }).pipe(
        Command.map(mapObsidianOutcome),
      ),
    ),
  ObsidianUnlinkFolder: ($) =>
    $.evolve({
      obsFolderName: null,
      obsLastSyncedAt: null,
      obsSyncing: false,
      obsError: null,
    }).run(UnlinkObsidianFolder.make()),
  ObsidianSyncDone: ($, { ok, folderName, source, lastSyncedAt, error }) => {
    if (!ok) {
      return $.evolve({
        obsSyncing: false,
        obsError: error,
      });
    }
    const nextSource = source && source.trim() ? source : $.model.source;
    const sourceChanged = nextSource !== $.model.source;
    if (sourceChanged) {
      const nextCommits = appendCommitIfChanged(
        $.model.commits,
        `Sync Obsidian folder (${folderName ?? "vault"})`,
        nextSource,
        $.model.layers,
      );
      const nextRev = $.model.syncEditRev + 1;
      const nextModel = {
        ...$.model,
        source: nextSource,
        presetId: "saved",
        commits: nextCommits,
        syncEditRev: nextRev,
      };
      return $.evolve({
        source: nextSource,
        presetId: "saved",
        chapterEditorDraft: null,
        commits: nextCommits,
        syncEditRev: nextRev,
        ghStatus: nextSyncStatusAfterEdit($.model, nextSource),
        obsFolderName: folderName ?? $.model.obsFolderName,
        obsLastSyncedAt: lastSyncedAt ?? Date.now(),
        obsSyncing: false,
        obsError: null,
      }).run(...persistSourceCmds($.model, nextModel, nextRev));
    }
    return $.evolve({
      obsFolderName: folderName ?? $.model.obsFolderName,
      obsLastSyncedAt: lastSyncedAt ?? Date.now(),
      obsSyncing: false,
      obsError: null,
    });
  },
  ToggleGitHubSection: ($) => $.evolve({ ghSectionOpen: !$.model.ghSectionOpen, coldBackupError: null, ghError: null }),
  ToggleExportsSection: ($) => $.evolve({ exportsSectionOpen: !$.model.exportsSectionOpen }),
  ColdBackupAction: ($, { action }) =>
    $.evolve({ coldBackupBusy: true, coldBackupError: null }).run(
      RunColdBackupAction.make({ action }).pipe(
        Command.map((res) =>
          Msg.ColdBackupDone({
            ok: res.ok,
            connected: res.status?.connected ?? $.model.coldBackupConnected,
            owner: res.status?.owner ?? $.model.coldBackupOwner,
            repo: res.status?.repo ?? $.model.coldBackupRepo,
            branch: res.status?.branch ?? $.model.coldBackupBranch,
            path: res.status?.path ?? $.model.coldBackupPath,
            dirty: res.status?.dirty ?? false,
            lastBackedUpAt: res.status?.lastBackedUpAt ?? $.model.coldBackupLastAt,
            nextBackupAt: res.status?.nextBackupAt ?? null,
            error: res.error ?? res.status?.lastError ?? null,
          }),
        ),
      ),
    ),
  ColdBackupDisconnect: ($) =>
    $.evolve({ coldBackupBusy: true, coldBackupError: null }).run(
      DisconnectColdBackup.make().pipe(
        Command.map((res) =>
          Msg.ColdBackupDone({
            ok: res.ok,
            connected: false,
            owner: null,
            repo: null,
            branch: "main",
            path: "study.leaf",
            dirty: false,
            lastBackedUpAt: null,
            nextBackupAt: null,
            error: res.error ?? null,
          }),
        ),
      ),
    ),
  ColdBackupDone: ($, { ok, connected, owner, repo, branch, path, dirty, lastBackedUpAt, error }) =>
    $.evolve({
      coldBackupBusy: false,
      coldBackupConnected: connected,
      coldBackupOwner: owner,
      coldBackupRepo: repo,
      coldBackupBranch: branch ?? "main",
      coldBackupPath: path ?? "study.leaf",
      coldBackupDirty: dirty,
      coldBackupLastAt: lastBackedUpAt,
      coldBackupError: ok ? null : (error ?? "GitHub cold backup failed."),
      ghStatus: "disconnected",
      ghSectionOpen: !ok && !connected ? true : false,
      ghTokenFormOpen: false,
      ghTokenDraft: "",
      ghRepos: [],
      ghError: null,
    }),
  AccountStartSignIn: ($) =>
    $.evolve({ accountStatus: "connecting", accountError: null }).run(
      StartRouteBibleSignIn.make().pipe(
        Command.map((res) => (res.error ? Msg.AccountSignInFailed({ error: res.error }) : Msg.Noop())),
      ),
    ),
  AccountSignInFailed: ($, { error }) =>
    $.evolve({ accountStatus: "disconnected", accountError: error }),
  AccountSignOut: ($) =>
    $.evolve({
      accountUserId: null,
      accountUserName: null,
      accountStatus: "disconnected",
      accountJustSignedIn: false,
      accountRev: 0,
      accountMarksCount: 0,
      accountNotesCount: 0,
      accountReadsCount: 0,
      accountError: null,
      coldBackupConnected: false,
      coldBackupOwner: null,
      coldBackupRepo: null,
      coldBackupBranch: "main",
      coldBackupPath: "study.leaf",
      coldBackupDirty: false,
      coldBackupLastAt: null,
      coldBackupBusy: false,
      coldBackupError: null,
    }).run(SignOutRouteBible.make()),
  AccountEventReceived: ($, { type, status, rev, source, userId, userName, self, marks, notes, reads, coldBackup, error }) => {
    if (type === "status" && status) {
      return $.evolve({
        accountStatus: status,
        accountUserId: status === "disconnected" ? null : (userId ?? $.model.accountUserId),
        accountUserName: status === "disconnected" ? null : (userName ?? $.model.accountUserName),
      });
    }
    if (type === "error") {
      return $.evolve({ accountError: error ?? "route.bible account sync error." });
    }
    if ((type === "snapshot" || type === "sync_update") && source && source.trim()) {
      const cbPatch = coldBackup
        ? {
            coldBackupConnected: coldBackup.connected,
            coldBackupOwner: coldBackup.owner,
            coldBackupRepo: coldBackup.repo,
            coldBackupBranch: coldBackup.branch,
            coldBackupPath: coldBackup.path,
            coldBackupDirty: coldBackup.dirty,
            coldBackupLastAt: coldBackup.lastBackedUpAt,
            coldBackupError: coldBackup.lastError,
          }
        : {};
      const hasLeafContent = (src: string): boolean => {
        const parsed = parseDocument(src);
        return parsed.artifacts.length > 0 || parsed.chains.length > 0 || parsed.rules.length > 0;
      };
      const isUserStudy = !PRESETS.some((p) => p.id === $.model.presetId);
      const localHasContent = isUserStudy && hasLeafContent($.model.source);
      const serverHasContent = hasLeafContent(source);

      // 1. Never overwrite a non-empty local study with an empty cloud `.leaf` header (regardless of rev).
      // 2. On fresh OAuth sign-in, if BOTH local and cloud have content and differ, union-merge instead of wiping local!
      if (
        type === "snapshot" &&
        localHasContent &&
        (!serverHasContent || ($.model.accountJustSignedIn && hasSemanticLeafChanges(source, $.model.source)))
      ) {
        const nextModel = {
          ...$.model,
          ...cbPatch,
          presetId: "saved",
          accountUserId: userId ?? $.model.accountUserId,
          accountUserName: userName ?? $.model.accountUserName,
          accountStatus: "connected" as const,
          accountJustSignedIn: false,
          accountRev: rev ?? $.model.accountRev,
          accountMarksCount: marks ?? $.model.accountMarksCount,
          accountNotesCount: notes ?? $.model.accountNotesCount,
          accountReadsCount: reads ?? $.model.accountReadsCount,
          accountError: null,
          welcomeDismissed: true,
        };
        return $.set(nextModel).run(
          persistCmd(nextModel),
          SendAccountEdit.make({ source: $.model.source, forceUnion: true }),
        );
      }

      const changed = !self && hasSemanticLeafChanges($.model.source, source);
      const nextCommits =
        changed && localHasContent
          ? appendCommitIfChanged($.model.commits, "Auto-save before account sync", $.model.source, $.model.layers)
          : $.model.commits;
      let nextSyncedSource = source;
      let nextOrderMode = $.model.orderMode;
      if (changed && $.model.orderMode !== "canonical") {
        if ($.model.orderMode === "chronological" || $.model.orderMode === "recent") {
          try {
            nextSyncedSource = orderDocument(source, $.model.orderMode, []);
          } catch {
            nextOrderMode = "canonical";
          }
        } else {
          nextOrderMode = "canonical";
        }
      }
      const nextModel = changed
        ? {
            ...$.model,
            ...cbPatch,
            source: nextSyncedSource,
            orderMode: nextOrderMode,
            commits: nextCommits,
            presetId: "saved",
            chapterEditorDraft: null,
            accountUserId: userId ?? $.model.accountUserId,
            accountUserName: userName ?? $.model.accountUserName,
            accountStatus: "connected" as const,
            accountJustSignedIn: false,
            accountRev: rev ?? $.model.accountRev,
            accountMarksCount: marks ?? $.model.accountMarksCount,
            accountNotesCount: notes ?? $.model.accountNotesCount,
            accountReadsCount: reads ?? $.model.accountReadsCount,
            accountError: null,
            welcomeDismissed: true,
          }
        : {
            ...$.model,
            ...cbPatch,
            accountUserId: userId ?? $.model.accountUserId,
            accountUserName: userName ?? $.model.accountUserName,
            accountStatus: "connected" as const,
            accountJustSignedIn: false,
            accountRev: rev ?? $.model.accountRev,
            accountMarksCount: marks ?? $.model.accountMarksCount,
            accountNotesCount: notes ?? $.model.accountNotesCount,
            accountReadsCount: reads ?? $.model.accountReadsCount,
            accountError: null,
          };
      return changed ? $.set(nextModel).run(persistCmd(nextModel)) : $.set(nextModel);
    }
    return $.model;
  },
  CommitDraftInput: ($, { value }) => $.evolve({ commitDraft: value }),
  ToggleCommitDiff: ($, { id }) =>
    $.evolve({ expandedCommitId: $.model.expandedCommitId === id ? null : id }),
  SaveCommitSnapshot: ($) => {
    const prevSource = $.model.commits[$.model.commits.length - 1]?.source ?? null;
    const explicitDraft = $.model.commitDraft.trim();
    const localMsg = resolveCommitMessage(prevSource, $.model.source, explicitDraft, "study.leaf", false);
    const gitMsg = resolveCommitMessage(
      $.model.ghSyncedSource ?? prevSource,
      $.model.source,
      explicitDraft,
      $.model.ghPath || "study.leaf",
      true,
    );
    const nextCommits = appendCommitIfChanged($.model.commits, localMsg, $.model.source, $.model.layers);
    const cmds: AppCmd[] = [persistCmd({ ...$.model, commits: nextCommits })];
    if (isGitHubConnected($.model)) {
      cmds.push(
        PushGitHubStudy.make({
          localSource: $.model.source,
          layers: [...$.model.layers],
          message: gitMsg,
        }).pipe(Command.map(mapSyncOutcome)),
      );
    }
    return $.evolve({
      commits: nextCommits,
      commitDraft: "",
      ghStatus: isGitHubConnected($.model) ? "syncing" : $.model.ghStatus,
      ghError: null,
    }).run(...cmds);
  },
  RestoreCommit: ($, { id }) => {
    const target = $.model.commits.find((c) => c.id === id);
    if (!target) return $.model;
    const withBackup = appendCommitIfChanged(
      $.model.commits,
      "Auto-save before restore",
      $.model.source,
      $.model.layers,
    );
    const nextCommits = appendCommitIfChanged(
      withBackup,
      `Restore: ${target.message}`,
      target.source,
      target.layers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = {
      ...$.model,
      source: target.source,
      layers: [...target.layers],
      commits: nextCommits,
      presetId: "saved",
      syncEditRev: nextRev,
    };
    return $.evolve({
      source: target.source,
      presetId: "saved",
      layers: [...target.layers],
      commits: nextCommits,
      syncEditRev: nextRev,
      ghStatus: nextSyncStatusAfterEdit($.model, target.source),
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
  OpenSyncPanel: ($) => {
    const cmds: AppCmd[] = [];
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    const step = $.evolve({
      openPanel: "script",
      scriptTab: "history",
      ghError: null,
    });
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  VaultHydrated: ($, {
    source,
    layers,
    commits,
    oauthEnabled,
    connection,
    obsidianFolder,
    account,
    accountJustSignedIn,
    accountError,
    oauthCode,
    oauthInstallationId,
    oauthError,
  }) => {
    const nextSource = source && source.trim() ? source : $.model.source;
    const nextLayers = layers.length > 0 ? [...layers] : [...$.model.layers];
    const nextCommits = commits.length > $.model.commits.length ? [...commits] : [...$.model.commits];
    const obsName = obsidianFolder?.folderName ?? $.model.obsFolderName;
    const obsSyncedAt = obsidianFolder?.lastSyncedAt ?? $.model.obsLastSyncedAt;
    const cmds: AppCmd[] = [];
    if (account) {
      cmds.push(ConnectRouteBibleAccount.make());
    }
    const nextAccountStatus = account
      ? $.model.accountStatus === "connected"
        ? ("connected" as const)
        : ("connecting" as const)
      : ("disconnected" as const);

    if (oauthCode) {
      cmds.push(
        CompleteGitHubOAuth.make({ code: oauthCode, installationId: oauthInstallationId }).pipe(
          Command.map((res) =>
            Msg.GitHubOAuthCompleted({
              ok: res.ok,
              login: res.login,
              repos: [...res.repos],
              error: res.error,
            }),
          ),
        ),
      );
      return $.evolve({
        source: nextSource,
        layers: nextLayers,
        commits: nextCommits,
        presetId: source && source.trim() ? "saved" : $.model.presetId,
        obsFolderName: obsName,
        obsLastSyncedAt: obsSyncedAt,
        accountUserId: account?.userId ?? $.model.accountUserId,
        accountUserName: account?.userName ?? $.model.accountUserName,
        accountStatus: nextAccountStatus,
        accountJustSignedIn,
        accountError,
        ghSectionOpen: true,
        ghOAuthEnabled: oauthEnabled,
        ghStatus: "connecting",
        ghError: null,
        openPanel: "script",
        scriptTab: "history",
      }).run(...cmds);
    }

    if (connection) {
      lastBackgroundPullAt = Date.now();
      cmds.push(
        PullGitHubStudy.make({
          localSource: nextSource,
          localLayers: nextLayers,
          ignoreEtag: false,
        }).pipe(Command.map(mapSyncOutcome)),
      );
      return $.evolve({
        source: nextSource,
        layers: nextLayers,
        commits: nextCommits,
        presetId: source && source.trim() ? "saved" : $.model.presetId,
        obsFolderName: obsName,
        obsLastSyncedAt: obsSyncedAt,
        accountUserId: account?.userId ?? $.model.accountUserId,
        accountUserName: account?.userName ?? $.model.accountUserName,
        accountStatus: nextAccountStatus,
        accountJustSignedIn,
        accountError,
        ghSectionOpen: true,
        ghOAuthEnabled: oauthEnabled,
        ghStatus: connection.remoteExists ? "syncing" : "needs_init",
        ghLogin: connection.login,
        ghOwner: connection.owner,
        ghRepo: connection.repo,
        ghBranch: connection.branch,
        ghPath: connection.path,
        ghAutoSync: connection.autoSync,
        ghRemoteExists: connection.remoteExists,
        ghSyncedSource: connection.syncedSource,
        ghSyncedLayersSig: connection.syncedLayersSig,
        ghError: oauthError,
      }).run(...cmds);
    }

    const fallbackStep = $.evolve({
      source: nextSource,
      layers: nextLayers,
      commits: nextCommits,
      presetId: source && source.trim() ? "saved" : $.model.presetId,
      obsFolderName: obsName,
      obsLastSyncedAt: obsSyncedAt,
      accountUserId: account?.userId ?? $.model.accountUserId,
      accountUserName: account?.userName ?? $.model.accountUserName,
      accountStatus: nextAccountStatus,
      accountJustSignedIn,
      accountError,
      ghOAuthEnabled: oauthEnabled,
      ghStatus: oauthError ? "error" : "disconnected",
      ghError: oauthError,
      ghSectionOpen: Boolean(oauthError) || $.model.ghSectionOpen,
      openPanel: oauthError ? "script" : $.model.openPanel,
      scriptTab: oauthError ? "history" : $.model.scriptTab,
    });
    return cmds.length > 0 ? fallbackStep.run(...cmds) : fallbackStep;
  },
  GitHubStartOAuth: ($, { intent }) =>
    $.evolve({ ghError: null }).run(
      StartGitHubOAuth.make({ intent }).pipe(
        Command.map((res) => (res.error ? Msg.GitHubOAuthFailed({ error: res.error }) : Msg.Noop())),
      ),
    ),
  GitHubOAuthFailed: ($, { error }) =>
    $.evolve({ ghStatus: "error", ghError: error, ghTokenFormOpen: true }),
  GitHubOAuthCompleted: ($, { ok, login, repos, error }) => {
    if (!ok || !login) {
      return $.evolve({
        ghStatus: "error",
        ghError: error ?? "Could not complete GitHub sign-in.",
      });
    }
    // Single-repo GitHub App happy path:
    // When signed in to route.bible, hand the repo directly to UserLeafDO.alarm() automatic cold backup!
    if (repos.length === 1) {
      const single = repos[0];
      if ($.model.accountUserId) {
        return $.evolve({
          coldBackupBusy: true,
          coldBackupError: null,
          ghLogin: login,
          ghRepos: [...repos],
          ghRepoDraft: single.fullName,
          ghBranchDraft: single.defaultBranch,
          ghError: null,
        }).run(
          EnableColdBackupOAuthRepo.make({
            repoSlug: single.fullName,
            branch: single.defaultBranch,
            path: $.model.ghPathDraft || "study.leaf",
          }).pipe(
            Command.map((res) =>
              Msg.ColdBackupDone({
                ok: res.ok,
                connected: res.status?.connected ?? false,
                owner: res.status?.owner ?? null,
                repo: res.status?.repo ?? null,
                branch: res.status?.branch ?? single.defaultBranch,
                path: res.status?.path ?? ($.model.ghPathDraft || "study.leaf"),
                dirty: res.status?.dirty ?? false,
                lastBackedUpAt: res.status?.lastBackedUpAt ?? null,
                nextBackupAt: res.status?.nextBackupAt ?? null,
                error: res.error,
              }),
            ),
          ),
        );
      }
      const isDefaultDemo = PRESETS.some((p) => p.id === $.model.presetId);
      return $.evolve({
        ghStatus: "syncing",
        ghLogin: login,
        ghRepos: [...repos],
        ghRepoDraft: single.fullName,
        ghBranchDraft: single.defaultBranch,
        ghError: null,
      }).run(
        ConnectGitHubOAuthRepo.make({
          repoSlug: single.fullName,
          branch: single.defaultBranch,
          path: $.model.ghPathDraft || "study.leaf",
          localSource: $.model.source,
          isDefaultDemo,
        }).pipe(Command.map(mapSyncOutcome)),
      );
    }
    const first = repos[0];
    return $.evolve({
      ghStatus: "picking_repo",
      ghLogin: login,
      ghRepos: [...repos],
      ghRepoDraft: first ? first.fullName : `${login}/bible-study`,
      ghBranchDraft: first ? first.defaultBranch : "main",
      ghError: null,
    });
  },
  GitHubToggleTokenForm: ($) =>
    $.evolve({ ghTokenFormOpen: !$.model.ghTokenFormOpen, ghError: null }),
  GitHubRepoDraftInput: ($, { value }) => $.evolve({ ghRepoDraft: value, ghError: null }),
  GitHubBranchDraftInput: ($, { value }) => $.evolve({ ghBranchDraft: value, ghError: null }),
  GitHubPathDraftInput: ($, { value }) => $.evolve({ ghPathDraft: value, ghError: null }),
  GitHubTokenDraftInput: ($, { value }) => $.evolve({ ghTokenDraft: value, ghError: null }),
  GitHubPickRepo: ($, { fullName, branch }) =>
    $.evolve({ ghRepoDraft: fullName, ghBranchDraft: branch, ghError: null }),
  GitHubConnectSubmit: ($) => {
    if ($.model.accountUserId) {
      const isPicker = $.model.ghStatus === "picking_repo";
      const mapCold = (res: {
        readonly ok: boolean;
        readonly status: {
          readonly connected: boolean;
          readonly owner: string | null;
          readonly repo: string | null;
          readonly branch: string;
          readonly path: string;
          readonly dirty: boolean;
          readonly lastBackedUpAt: number | null;
          readonly nextBackupAt: number | null;
        } | null;
        readonly error: string | null;
      }) =>
        Msg.ColdBackupDone({
          ok: res.ok,
          connected: res.status?.connected ?? false,
          owner: res.status?.owner ?? null,
          repo: res.status?.repo ?? null,
          branch: res.status?.branch ?? ($.model.ghBranchDraft || "main"),
          path: res.status?.path ?? ($.model.ghPathDraft || "study.leaf"),
          dirty: res.status?.dirty ?? false,
          lastBackedUpAt: res.status?.lastBackedUpAt ?? null,
          nextBackupAt: res.status?.nextBackupAt ?? null,
          error: res.error,
        });
      return $.evolve({ coldBackupBusy: true, coldBackupError: null, ghError: null }).run(
        isPicker
          ? EnableColdBackupOAuthRepo.make({
              repoSlug: $.model.ghRepoDraft,
              branch: $.model.ghBranchDraft || "main",
              path: $.model.ghPathDraft || "study.leaf",
            }).pipe(Command.map(mapCold))
          : EnableColdBackupToken.make({
              repoSlug: $.model.ghRepoDraft,
              branch: $.model.ghBranchDraft || "main",
              path: $.model.ghPathDraft || "study.leaf",
              token: $.model.ghTokenDraft,
            }).pipe(Command.map(mapCold)),
      );
    }
    const isDefaultDemo = PRESETS.some((p) => p.id === $.model.presetId);
    if ($.model.ghStatus === "picking_repo") {
      return $.evolve({ ghStatus: "syncing", ghError: null }).run(
        ConnectGitHubOAuthRepo.make({
          repoSlug: $.model.ghRepoDraft,
          branch: $.model.ghBranchDraft || "main",
          path: $.model.ghPathDraft || "study.leaf",
          localSource: $.model.source,
          isDefaultDemo,
        }).pipe(Command.map(mapSyncOutcome)),
      );
    }
    return $.evolve({ ghStatus: "connecting", ghError: null }).run(
      ConnectGitHubToken.make({
        repoSlug: $.model.ghRepoDraft,
        branch: $.model.ghBranchDraft || "main",
        path: $.model.ghPathDraft || "study.leaf",
        token: $.model.ghTokenDraft,
        localSource: $.model.source,
        isDefaultDemo,
      }).pipe(Command.map(mapSyncOutcome)),
    );
  },
  GitHubSyncNow: ($) => {
    if (!isGitHubConnected($.model)) return $.model;
    if ($.model.ghAutoSync && $.model.ghStatus === "pending") {
      return $.evolve({ ghStatus: "syncing", ghError: null }).run(
        PushGitHubStudy.make({
          localSource: $.model.source,
          layers: [...$.model.layers],
          message: "Sync study.leaf",
        }).pipe(Command.map(mapSyncOutcome)),
      );
    }
    lastBackgroundPullAt = Date.now();
    return $.evolve({ ghStatus: "syncing", ghError: null }).run(
      PullGitHubStudy.make({
        localSource: $.model.source,
        localLayers: [...$.model.layers],
        ignoreEtag: true,
      }).pipe(Command.map(mapSyncOutcome)),
    );
  },
  GitHubBackgroundPull: ($) => {
    if (!isGitHubConnected($.model)) return $.model;
    if (
      $.model.ghStatus === "syncing" ||
      $.model.ghStatus === "connecting" ||
      $.model.ghStatus === "needs_init" ||
      $.model.ghStatus === "needs_choice"
    ) {
      return $.model;
    }
    if ($.model.ghAutoSync && $.model.ghStatus === "pending") {
      return $.evolve({ ghStatus: "syncing", ghError: null }).run(
        PushGitHubStudy.make({
          localSource: $.model.source,
          layers: [...$.model.layers],
          message: "Sync study.leaf",
        }).pipe(Command.map(mapSyncOutcome)),
      );
    }
    const now = Date.now();
    if (now - lastBackgroundPullAt < 15_000) return $.model;
    lastBackgroundPullAt = now;
    return $.run(
      PullGitHubStudy.make({
        localSource: $.model.source,
        localLayers: [...$.model.layers],
        ignoreEtag: false,
      }).pipe(Command.map(mapSyncOutcome)),
    );
  },
  GitHubPushDebounceFired: ($, { rev, flush }) => {
    if (!flush || !$.model.ghAutoSync || !isGitHubConnected($.model) || rev !== $.model.syncEditRev) {
      return $.model;
    }
    return $.evolve({ ghStatus: "syncing", ghError: null }).run(
      PushGitHubStudy.make({
        localSource: $.model.source,
        layers: [...$.model.layers],
        message: resolveCommitMessage(
          $.model.ghSyncedSource,
          $.model.source,
          null,
          $.model.ghPath || "study.leaf",
          true,
        ),
      }).pipe(Command.map(mapSyncOutcome)),
    );
  },
  GitHubSyncDone: ($, { ok, offline, action, source, layers, connection, commits, error }) => {
    if (!ok) {
      return $.evolve({
        ghStatus: offline
          ? "offline"
          : $.model.ghStatus === "picking_repo"
            ? "picking_repo"
            : "error",
        ghError: offline ? "Offline — edits are saved locally and will sync when you reconnect." : error,
      });
    }
    const nextSource = source ?? $.model.source;
    const sourceChanged = nextSource !== $.model.source;
    const enabledByName = new Map(
      $.model.layers.map((l) => [sanitizeLayerFilename(l.name), l.enabled] as const),
    );
    const nextLayers =
      layers !== null
        ? layers.map((l) => ({
            ...l,
            enabled: enabledByName.get(sanitizeLayerFilename(l.name)) ?? l.enabled,
          }))
        : [...$.model.layers];
    const layersChanged =
      layers !== null && computeLayersSignature(nextLayers) !== computeLayersSignature($.model.layers);
    const commitMsg =
      action === "merged"
        ? "Sync & merge with GitHub"
        : action === "pulled"
          ? "Pull study.leaf from GitHub"
          : action === "connected"
            ? `Connected ${connection?.owner ?? ""}/${connection?.repo ?? ""}`
            : action === "pushed"
              ? "Push study.leaf to GitHub"
              : null;
    const nextCommits =
      (sourceChanged || layersChanged || action === "pushed") && commitMsg
        ? appendCommitIfChanged($.model.commits, commitMsg, nextSource, nextLayers)
        : $.model.commits;
    const nextStatus: GitHubSyncStatus =
      action === "needs_init"
        ? "needs_init"
        : action === "needs_choice"
          ? "needs_choice"
          : action === "unchanged" && $.model.ghStatus === "pending"
            ? "pending"
            : "synced";
    const nextModel = {
      ...$.model,
      source: nextSource,
      layers: nextLayers,
      commits: nextCommits,
    };
    const step = $.evolve({
      source: nextSource,
      layers: nextLayers,
      presetId:
        sourceChanged || layersChanged || action === "connected" || action === "pushed" || action === "merged"
          ? "saved"
          : $.model.presetId,
      chapterEditorDraft: sourceChanged ? null : $.model.chapterEditorDraft,
      commits: nextCommits,
      ghStatus: nextStatus,
      ghLogin: connection?.login ?? $.model.ghLogin,
      ghOwner: connection?.owner ?? $.model.ghOwner,
      ghRepo: connection?.repo ?? $.model.ghRepo,
      ghBranch: connection?.branch ?? $.model.ghBranch,
      ghPath: connection?.path ?? $.model.ghPath,
      ghAutoSync: connection?.autoSync ?? $.model.ghAutoSync,
      ghRemoteExists: connection?.remoteExists ?? $.model.ghRemoteExists,
      ghSyncedSource: connection ? connection.syncedSource : $.model.ghSyncedSource,
      ghSyncedLayersSig: connection ? connection.syncedLayersSig : $.model.ghSyncedLayersSig,
      ghError: null,
      ghTokenDraft: "",
      ghTokenFormOpen: false,
      ghRepos: [],
      ghRemoteCommits: commits.length > 0 ? [...commits] : $.model.ghRemoteCommits,
    });
    const ghCmds: AppCmd[] = [];
    if (sourceChanged || layersChanged || action === "pushed") {
      ghCmds.push(persistCmd(nextModel));
    }
    if (sourceChanged && $.model.accountUserId) {
      ghCmds.push(SendAccountEdit.make({ source: nextSource }));
    }
    return ghCmds.length > 0 ? step.run(...ghCmds) : step;
  },
  ToggleRemoteCommitDiff: ($, { sha, parentSha }) => {
    const key = `gh:${sha}`;
    if ($.model.expandedCommitId === key) {
      return $.evolve({ expandedCommitId: null, ghLoadingDiffSha: null });
    }
    const cmds: AppCmd[] = [];
    if (!getStudyTools()) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if ($.model.ghLoadedDiff?.sha === sha) {
      const step = $.evolve({ expandedCommitId: key, ghLoadingDiffSha: null });
      return cmds.length > 0 ? step.run(...cmds) : step;
    }
    cmds.push(
      FetchGitHubCommitDiff.make({ sha, parentSha }).pipe(
        Command.map((res) => Msg.RemoteCommitDiffLoaded(res)),
      ),
    );
    return $.evolve({
      expandedCommitId: key,
      ghLoadingDiffSha: sha,
      ghError: null,
    }).run(...cmds);
  },
  RemoteCommitDiffLoaded: ($, { ok, sha, currentSource, parentSource, error }) => {
    const clearLoading = $.model.ghLoadingDiffSha === sha ? null : $.model.ghLoadingDiffSha;
    if (!ok) {
      return $.evolve({
        ghLoadingDiffSha: clearLoading,
        expandedCommitId: $.model.expandedCommitId === `gh:${sha}` ? null : $.model.expandedCommitId,
        ghError: error ?? "Could not load commit diff from GitHub.",
      });
    }
    return $.evolve({
      ghLoadingDiffSha: clearLoading,
      ghLoadedDiff: { sha, currentSource, parentSource },
    });
  },
  RestoreRemoteCommit: ($, { sha, shortSha, message }) => {
    if (!isGitHubConnected($.model)) return $.model;
    return $.evolve({ ghRestoringSha: sha, ghError: null }).run(
      RestoreGitHubCommit.make({ sha, shortSha, message }).pipe(
        Command.map((res) => Msg.RemoteCommitRestored(res)),
      ),
    );
  },
  RemoteCommitRestored: ($, { ok, sha, shortSha, message, source, error }) => {
    const clearRestoring = $.model.ghRestoringSha === sha ? null : $.model.ghRestoringSha;
    if (!ok || source === null) {
      return $.evolve({
        ghRestoringSha: clearRestoring,
        ghError: error ?? "Could not restore commit from GitHub.",
      });
    }
    const withBackup = appendCommitIfChanged(
      $.model.commits,
      "Auto-save before restore",
      $.model.source,
      $.model.layers,
    );
    const nextCommits = appendCommitIfChanged(
      withBackup,
      `Restore ${shortSha}: ${message}`,
      source,
      $.model.layers,
    );
    const nextRev = $.model.syncEditRev + 1;
    const nextModel = {
      ...$.model,
      source,
      commits: nextCommits,
      presetId: "saved",
      syncEditRev: nextRev,
    };
    return $.evolve({
      source,
      presetId: "saved",
      chapterEditorDraft: null,
      commits: nextCommits,
      syncEditRev: nextRev,
      ghRestoringSha: clearRestoring,
      ghError: null,
      ghStatus: nextSyncStatusAfterEdit($.model, source),
    }).run(...persistSourceCmds($.model, nextModel, nextRev));
  },
};

export function renderSyncHistoryTab(
  h: Html.H<Msg>,
  model: Model,
  tools: StudyTools | null,
) {
  return (() => {
                    const latest = model.commits[model.commits.length - 1];
                    const isDirty =
                      !latest ||
                      hasSemanticLeafChanges(latest.source, model.source) ||
                      layersSignature(latest.layers) !== layersSignature(model.layers);
                    const connected = isGitHubConnected(model);
                    const localLines = model.source.split(/\r?\n/).filter((l) => l.trim()).length;
                    const needsDecision = model.ghStatus === "needs_init" || model.ghStatus === "needs_choice";
                    const sourceAheadOfGitHub =
                      connected &&
                      (!model.ghRemoteExists ||
                        model.ghSyncedSource === null ||
                        hasSemanticLeafChanges(model.ghSyncedSource, model.source));
                    const layersAheadOfGitHub =
                      connected && computeLayersSignature(model.layers) !== model.ghSyncedLayersSig;
                    const isAheadOfGitHub = sourceAheadOfGitHub || layersAheadOfGitHub;
                    const hasUnpushed = connected ? isAheadOfGitHub : isDirty;
                    const diffBaseSource = connected ? (model.ghSyncedSource ?? "") : (latest?.source ?? "");
                    const showTokenForm =
                      !model.coldBackupConnected &&
                      model.ghStatus !== "picking_repo" &&
                      model.ghStatus !== "connecting" &&
                      (!model.ghOAuthEnabled || model.ghTokenFormOpen);

                    const canFolderSync = supportsLocalFolderSync();
                    const coldRepoUrl =
                      model.coldBackupOwner && model.coldBackupRepo
                        ? `https://github.com/${model.coldBackupOwner}/${model.coldBackupRepo}/blob/${encodeURIComponent(model.coldBackupBranch)}/${model.coldBackupPath}`
                        : null;
                    const coldStatusLabel = model.coldBackupBusy
                      ? "Syncing…"
                      : model.coldBackupError
                        ? "Error"
                        : model.coldBackupDirty
                          ? "Queued"
                          : model.coldBackupLastAt
                            ? formatSyncTimeAgo(model.coldBackupLastAt)
                            : "Auto";
                    const accountStatsTitle = (() => {
                      const parts: string[] = [];
                      if (model.accountMarksCount > 0) parts.push(`${model.accountMarksCount} marks`);
                      if (model.accountNotesCount > 0) parts.push(`${model.accountNotesCount} notes`);
                      if (model.accountReadsCount > 0) parts.push(`${model.accountReadsCount} read`);
                      return parts.length > 0 ? parts.join(" · ") : "Live sync";
                    })();
                    const showColdSetup =
                      Boolean(model.accountUserId) &&
                      !model.coldBackupConnected &&
                      (model.ghSectionOpen ||
                        model.ghStatus === "connecting" ||
                        model.ghStatus === "picking_repo");

                    return h.div.class("drawer-panel-col history-col").children(
                      h.div.class("history-top").children(
                        // 1. Single primary Sync & Cold-Storage card
                        h.div.class("local-backup-card").children(
                          model.accountUserId
                            ? h.div.class("room-active-col").children(
                                h.div.class("sync-bar-head").children(
                                  h.span.class("sync-local-label").children(
                                    h.span.class(
                                      "local-status-dot",
                                      model.accountStatus !== "connected" && "is-warn",
                                    ),
                                    h.span.children(model.accountUserName || "route.bible"),
                                  ),
                                  h.span
                                    .class("sync-pill", model.accountStatus === "connected" ? "is-ok" : "is-warn")
                                    .attr("title", accountStatsTitle)
                                    .children(
                                      model.accountStatus === "connected"
                                        ? "Live"
                                        : model.accountStatus === "reconnecting"
                                          ? "Reconnecting"
                                          : "Connecting",
                                    ),
                                ),
                                h.div.class("sync-micro-row").children(
                                  h.a
                                    .class("sync-link-btn")
                                    .attr("href", "https://route.bible/schedule")
                                    .attr("target", "_blank")
                                    .attr("rel", "noreferrer")
                                    .children("Schedule ↗"),
                                  h.span.class("sync-sep").children("·"),
                                  h.a
                                    .class("sync-link-btn")
                                    .attr("href", "https://route.bible/account")
                                    .attr("target", "_blank")
                                    .attr("rel", "noreferrer")
                                    .children("Account ↗"),
                                  h.span.class("sync-sep").children("·"),
                                  h.button
                                    .class("sync-link-btn")
                                    .attr("type", "button")
                                    .on("click", Msg.AccountSignOut())
                                    .children("Sign out"),
                                ),
                                // Automatic GitHub cold backup (UserLeafDO.alarm())
                                h.div.class("cold-backup-row").children(
                                  model.coldBackupConnected
                                    ? h.div.class("room-active-col").children(
                                        h.div.class("sync-bar-head").children(
                                          h.a
                                            .class("sync-repo-link")
                                            .attr("href", coldRepoUrl ?? "#")
                                            .attr("target", "_blank")
                                            .attr("rel", "noreferrer")
                                            .attr(
                                              "title",
                                              `Automatic GitHub backup (${model.coldBackupBranch}:${model.coldBackupPath})`,
                                            )
                                            .children(
                                              icon(h, I.gitBranch, 13),
                                              `${model.coldBackupOwner}/${model.coldBackupRepo} ↗`,
                                            ),
                                          h.span
                                            .class(
                                              "sync-pill",
                                              model.coldBackupError ? "is-warn" : "is-ok",
                                            )
                                            .children(coldStatusLabel),
                                        ),
                                        h.div.class("sync-micro-row").children(
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ColdBackupAction({ action: "backup" }))
                                            .children(model.coldBackupBusy ? "Syncing…" : "Sync"),
                                          h.span.class("sync-sep").children("·"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .attr("title", "Pull & merge edits from GitHub")
                                            .on("click", Msg.ColdBackupAction({ action: "pull" }))
                                            .children("Pull"),
                                          h.span.class("sync-sep").children("·"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ColdBackupDisconnect())
                                            .children("Disconnect"),
                                        ),
                                      )
                                    : h.div.class("room-active-col").children(
                                        h.div.class("sync-bar-head").children(
                                          h.span.class("obs-meta").children("GitHub backup"),
                                          h.button
                                            .class("drop-pill")
                                            .attr("type", "button")
                                            .on("click", Msg.ToggleGitHubSection())
                                            .children(showColdSetup ? "Close" : "Enable"),
                                        ),
                                        showColdSetup
                                          ? model.ghStatus === "connecting" || model.coldBackupBusy
                                            ? h.span.class("sync-micro-hint").children("Connecting…")
                                            : model.ghStatus === "picking_repo"
                                              ? h.div.class("sync-setup").children(
                                                  model.ghRepos.length > 0
                                                    ? h.div.class("sync-repo-list").children(
                                                        ...model.ghRepos.slice(0, 8).map((r) =>
                                                          h.button
                                                            .key(`ghr:${r.fullName}`)
                                                            .class("import-tag-chip", model.ghRepoDraft === r.fullName && "is-active")
                                                            .attr("type", "button")
                                                            .on("click", Msg.GitHubPickRepo({ fullName: r.fullName, branch: r.defaultBranch }))
                                                            .children(r.fullName),
                                                        ),
                                                      )
                                                    : null,
                                                  model.ghRepos.length > 0
                                                    ? h.div.class("sync-form-grid").children(
                                                        h.input
                                                          .class("import-tag-input")
                                                          .attr("type", "text")
                                                          .attr("placeholder", "owner/repo")
                                                          .value(model.ghRepoDraft)
                                                          .on("input", ({ value }) => Msg.GitHubRepoDraftInput({ value })),
                                                        h.input
                                                          .class("import-tag-input sync-small-input")
                                                          .attr("type", "text")
                                                          .attr("placeholder", "study.leaf")
                                                          .value(model.ghPathDraft)
                                                          .on("input", ({ value }) => Msg.GitHubPathDraftInput({ value })),
                                                        h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubConnectSubmit())
                                                          .children("Enable"),
                                                      )
                                                    : h.div.class("sync-actions-row").children(
                                                        h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubStartOAuth({ intent: "install" }))
                                                          .children("Choose repo"),
                                                        h.a
                                                          .class("drop-pill")
                                                          .attr("href", "https://github.com/new?name=bible-study&visibility=private")
                                                          .attr("target", "_blank")
                                                          .attr("rel", "noreferrer")
                                                          .children("New repo ↗"),
                                                      ),
                                                )
                                              : h.div.class("sync-setup").children(
                                                  h.div.class("sync-micro-row").children(
                                                    model.ghOAuthEnabled
                                                      ? h.button
                                                          .class("drop-pill is-active")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubStartOAuth({ intent: "signin" }))
                                                          .children("Connect GitHub")
                                                      : null,
                                                    h.a
                                                      .class("sync-link-btn")
                                                      .attr("href", "https://github.com/new?name=bible-study&visibility=private")
                                                      .attr("target", "_blank")
                                                      .attr("rel", "noreferrer")
                                                      .children("New repo ↗"),
                                                    model.ghOAuthEnabled ? h.span.class("sync-sep").children("·") : null,
                                                    model.ghOAuthEnabled
                                                      ? h.button
                                                          .class("sync-link-btn")
                                                          .attr("type", "button")
                                                          .on("click", Msg.GitHubToggleTokenForm())
                                                          .children(model.ghTokenFormOpen ? "Hide" : "Token")
                                                      : null,
                                                  ),
                                                  showTokenForm
                                                    ? h.div.class("sync-token-form").children(
                                                        h.div.class("sync-form-grid").children(
                                                          h.input
                                                            .class("import-tag-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "GitHub repository (owner/repo)")
                                                            .attr("placeholder", "owner/repo")
                                                            .value(model.ghRepoDraft)
                                                            .on("input", ({ value }) => Msg.GitHubRepoDraftInput({ value })),
                                                          h.input
                                                            .class("import-tag-input sync-small-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "File path in repository")
                                                            .attr("placeholder", "study.leaf")
                                                            .value(model.ghPathDraft)
                                                            .on("input", ({ value }) => Msg.GitHubPathDraftInput({ value })),
                                                          h.input
                                                            .class("import-tag-input sync-branch-input")
                                                            .attr("type", "text")
                                                            .attr("aria-label", "Git branch")
                                                            .attr("placeholder", "main")
                                                            .value(model.ghBranchDraft)
                                                            .on("input", ({ value }) => Msg.GitHubBranchDraftInput({ value })),
                                                        ),
                                                        h.div.class("sync-form-grid").children(
                                                          h.input
                                                            .class("import-tag-input")
                                                            .attr("type", "password")
                                                            .attr("autocomplete", "off")
                                                            .attr("aria-label", "Fine-grained GitHub token")
                                                            .attr("placeholder", "github_pat_...")
                                                            .value(model.ghTokenDraft)
                                                            .on("input", ({ value }) => Msg.GitHubTokenDraftInput({ value }))
                                                            .on(
                                                              "keydown",
                                                              ({ key }) => (key === "Enter" ? Msg.GitHubConnectSubmit() : undefined),
                                                              { preventDefault: true },
                                                            ),
                                                          h.button
                                                            .class("drop-pill is-active")
                                                            .attr("type", "button")
                                                            .on("click", Msg.GitHubConnectSubmit())
                                                            .children("Enable"),
                                                        ),
                                                      )
                                                    : null,
                                                )
                                          : null,
                                      ),
                                  model.coldBackupError || model.ghError
                                    ? h.div.class("sync-error").children(
                                        h.span.children(model.coldBackupError ?? model.ghError ?? ""),
                                      )
                                    : null,
                                ),
                              )
                            : h.div.class("sync-bar-head").children(
                                h.span.class("sync-local-label").children(
                                  h.span.class("local-status-dot"),
                                  h.span.children("Local"),
                                ),
                                h.button
                                  .class("drop-pill is-active")
                                  .attr("type", "button")
                                  .on("click", Msg.AccountStartSignIn())
                                  .children(model.accountStatus === "connecting" ? "Connecting…" : "Sign in"),
                              ),
                          model.accountError
                            ? h.div.class("sync-error").children(h.span.children(model.accountError))
                            : null,
                        ),

                        // 2. Quiet collapsed disclosure for Folder & Snapshots (full-row clickable)
                        h.div.class("exports-disclosure-card", model.exportsSectionOpen && "is-open").children(
                          h.button
                            .class("exports-disclosure-btn")
                            .attr("type", "button")
                            .attr("aria-expanded", model.exportsSectionOpen ? "true" : "false")
                            .on("click", Msg.ToggleExportsSection())
                            .children(
                              h.span.class("exports-disclosure-lbl").children("Folder & snapshots"),
                              h.span.class("gh-disclosure-caret").children(model.exportsSectionOpen ? "▾" : "▸"),
                            ),
                          model.exportsSectionOpen
                            ? h.div.class("exports-disclosure-body").children(
                                h.div.class("obsidian-bridge-row").children(
                                  model.obsFolderName
                                    ? h.div.class("sync-bar-head").children(
                                        h.span.class("obs-folder-label").children(
                                          `${model.obsFolderName}/`,
                                          model.obsLastSyncedAt
                                            ? h.span.class("obs-meta").children(` · ${formatSyncTimeAgo(model.obsLastSyncedAt)}`)
                                            : null,
                                        ),
                                        h.div.class("obs-actions").children(
                                          h.button
                                            .class("drop-pill is-active")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianSyncNow())
                                            .children(model.obsSyncing ? "Syncing…" : "Sync"),
                                          h.button
                                            .class("sync-link-btn")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianUnlinkFolder())
                                            .children("Unlink"),
                                        ),
                                      )
                                    : canFolderSync
                                      ? h.div.class("sync-bar-head").children(
                                          h.span.class("obs-meta").children("Local folder"),
                                          h.button
                                            .class("drop-pill")
                                            .attr("type", "button")
                                            .on("click", Msg.ObsidianLinkFolder())
                                            .children(model.obsSyncing ? "Syncing…" : "Link…"),
                                        )
                                      : h.div.class("obs-meta").children("CLI: leaf sync study.leaf ./vault"),
                                  model.obsError
                                    ? h.div.class("sync-error").children(h.span.children(model.obsError))
                                    : null,
                                ),
                                h.div.class("history-commit-row").children(
                                  h.input
                                    .class("import-tag-input history-msg-input")
                                    .attr("type", "text")
                                    .attr("value", model.commitDraft)
                                    .attr("placeholder", "Snapshot…")
                                    .on("input", ({ value }) => Msg.CommitDraftInput({ value }))
                                    .on(
                                      "keydown",
                                      ({ key }) => (key === "Enter" ? Msg.SaveCommitSnapshot() : undefined),
                                      { preventDefault: true },
                                    ),
                                  h.button
                                    .class("drop-pill")
                                    .attr("type", "button")
                                    .on("click", Msg.SaveCommitSnapshot())
                                    .children("Save"),
                                ),
                              )
                            : null,
                        ),
                      ),
                      h.div.class("history-list").children(
                        ...(hasUnpushed && !needsDecision
                          ? [
                              (() => {
                                const isExpanded = model.expandedCommitId === "working";
                                const diffData =
                                  isExpanded && tools
                                    ? tools.summarizeSemanticLeafDiff(diffBaseSource, model.source, 2)
                                    : null;
                                return h.div.key("working").class("history-item is-working").children(
                                  h.div.class("history-item-head").children(
                                    h.div.class("history-item-main").children(
                                      h.div.class("history-msg").children(
                                        connected ? "Unpushed changes" : "Working tree changes",
                                        h.span
                                          .class("import-fmt-pill")
                                          .children(connected ? "UNPUSHED" : "UNCOMMITTED"),
                                      ),
                                      h.div.class("history-meta").children(
                                        diffData
                                          ? diffData.added === 0 && diffData.removed === 0 && layersAheadOfGitHub
                                            ? `${model.layers.length} overlay layer${model.layers.length === 1 ? "" : "s"} changed · ahead of GitHub`
                                            : `+${diffData.added} / −${diffData.removed} lines vs ${connected ? (model.ghRemoteExists ? "GitHub" : "empty repo") : latest ? "HEAD" : "empty"}`
                                          : connected
                                            ? !model.ghRemoteExists
                                              ? `${localLines} lines · not on GitHub yet`
                                              : !sourceAheadOfGitHub && layersAheadOfGitHub
                                                ? "Overlay layers changed · ahead of GitHub"
                                                : `${localLines} lines · ahead of GitHub${layersAheadOfGitHub ? ` · ${model.layers.length} layers` : ""}`
                                            : `Uncommitted edits vs ${latest ? "HEAD" : "empty"}`,
                                      ),
                                    ),
                                    h.div.class("history-item-actions").children(
                                      h.button
                                        .class("ico-pill", isExpanded && "is-active")
                                        .attr("type", "button")
                                        .attr("aria-label", isExpanded ? "Hide diff" : "Show diff")
                                        .attr("title", isExpanded ? "Hide diff" : "Show working tree diff")
                                        .on("click", Msg.ToggleCommitDiff({ id: "working" }))
                                        .children(icon(h, I.diff, 14)),
                                    ),
                                  ),
                                  isExpanded && diffData
                                    ? renderLeafDiffBox(
                                        h,
                                        tools,
                                        diffData,
                                        "w",
                                        layersAheadOfGitHub
                                          ? "Overlay layer changes pending push to layers/*.leaf."
                                          : "No line changes.",
                                      )
                                    : null,
                                );
                              })(),
                            ]
                          : []),
                        ...(connected && model.ghRemoteCommits.length > 0
                          ? model.ghRemoteCommits.slice(0, 15).map((rc, idx) => {
                              const diffKey = `gh:${rc.sha}`;
                              const isHead = idx === 0 && !hasUnpushed;
                              const isExpanded = model.expandedCommitId === diffKey;
                              const isLoadingDiff = isExpanded && model.ghLoadingDiffSha === rc.sha;
                              const loadedDiff =
                                isExpanded && model.ghLoadedDiff?.sha === rc.sha ? model.ghLoadedDiff : null;
                              const diffData =
                                loadedDiff && tools
                                  ? tools.summarizeSemanticLeafDiff(loadedDiff.parentSource, loadedDiff.currentSource, 2)
                                  : null;
                              const isRestoring = model.ghRestoringSha === rc.sha;
                              return h.div.key(`rc:${rc.sha}`).class("history-item").children(
                                h.div.class("history-item-head").children(
                                  h.div.class("history-item-main").children(
                                    h.div.class("history-msg").children(
                                      rc.message,
                                      h.span.class("import-fmt-pill").children(isHead ? "HEAD" : rc.shortSha),
                                    ),
                                    h.div.class("history-meta").children(
                                      `${formatCommitTime(rc.timestampSec)} · ${rc.author}${
                                        isHead ? ` · ${rc.shortSha}` : ""
                                      }${diffData ? ` · +${diffData.added} / −${diffData.removed}` : ""}`,
                                    ),
                                  ),
                                  h.div.class("history-item-actions").children(
                                    h.button
                                      .class("ico-pill", isExpanded && "is-active")
                                      .attr("type", "button")
                                      .attr("aria-label", isExpanded ? "Hide commit diff" : "Show commit diff")
                                      .attr("title", isExpanded ? "Hide diff" : `Show diff for ${rc.shortSha}`)
                                      .on(
                                        "click",
                                        Msg.ToggleRemoteCommitDiff({ sha: rc.sha, parentSha: rc.parentSha }),
                                      )
                                      .children(icon(h, I.diff, 14)),
                                    !isHead
                                      ? h.button
                                          .class("ico-pill")
                                          .attr("type", "button")
                                          .attr("aria-label", `Restore snapshot ${rc.shortSha}`)
                                          .attr("title", isRestoring ? "Restoring…" : `Restore ${rc.shortSha}`)
                                          .on(
                                            "click",
                                            Msg.RestoreRemoteCommit({
                                              sha: rc.sha,
                                              shortSha: rc.shortSha,
                                              message: rc.message,
                                            }),
                                          )
                                          .children(icon(h, I.history, 14))
                                      : null,
                                    h.a
                                      .class("ico-pill sync-ext-link")
                                      .attr("href", rc.htmlUrl)
                                      .attr("target", "_blank")
                                      .attr("rel", "noreferrer")
                                      .attr("title", `View ${rc.shortSha} on GitHub`)
                                      .attr("aria-label", `View commit ${rc.shortSha} on GitHub`)
                                      .children(icon(h, I.arrowUpRight, 13)),
                                  ),
                                ),
                                isExpanded
                                  ? isLoadingDiff || !diffData
                                    ? h.div.class("leaf-diff-box").children(
                                        h.div.class("leaf-diff-empty").children("Loading commit diff from GitHub…"),
                                      )
                                    : renderLeafDiffBox(
                                        h,
                                        tools,
                                        diffData,
                                        `r:${rc.shortSha}:`,
                                        "No text changes in this file.",
                                      )
                                  : null,
                              );
                            })
                          : [...model.commits].reverse().map((c, idx) => {
                              const origIdx = model.commits.length - 1 - idx;
                              const prevCommit = origIdx > 0 ? model.commits[origIdx - 1] : null;
                              const lineCount = c.source.split(/\r?\n/).filter((l) => l.trim()).length;
                              const isHead = idx === 0 && !isDirty;
                              const isExpanded = model.expandedCommitId === c.id;
                              const diffData =
                                isExpanded && tools
                                  ? tools.summarizeSemanticLeafDiff(prevCommit?.source ?? "", c.source, 2)
                                  : null;
                              return h.div.key(c.id).class("history-item").children(
                                h.div.class("history-item-head").children(
                                  h.div.class("history-item-main").children(
                                    h.div.class("history-msg").children(
                                      c.message,
                                      isHead ? h.span.class("import-fmt-pill").children("HEAD") : null,
                                    ),
                                    h.div.class("history-meta").children(
                                      `${formatCommitTime(c.timestampSec)} · ${lineCount} lines${
                                        diffData ? ` · +${diffData.added} / −${diffData.removed}` : ""
                                      }${c.layers.length > 0 ? ` · ${c.layers.length} layers` : ""}`,
                                    ),
                                  ),
                                  h.div.class("history-item-actions").children(
                                    h.button
                                      .class("ico-pill", isExpanded && "is-active")
                                      .attr("type", "button")
                                      .attr("aria-label", isExpanded ? "Hide diff" : "Show diff")
                                      .attr("title", isExpanded ? "Hide diff" : "Show snapshot diff")
                                      .on("click", Msg.ToggleCommitDiff({ id: c.id }))
                                      .children(icon(h, I.diff, 14)),
                                    !isHead
                                      ? h.button
                                          .class("ico-pill")
                                          .attr("type", "button")
                                          .attr("aria-label", "Restore snapshot")
                                          .attr("title", "Restore this snapshot")
                                          .on("click", Msg.RestoreCommit({ id: c.id }))
                                          .children(icon(h, I.history, 14))
                                      : null,
                                  ),
                                ),
                                isExpanded && diffData
                                  ? renderLeafDiffBox(
                                      h,
                                      tools,
                                      diffData,
                                      `c:${c.id}:`,
                                      "No text changes from previous snapshot.",
                                    )
                                  : null,
                              );
                            })),
                      ),
                    );
                  })();
}
