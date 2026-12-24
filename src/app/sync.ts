import { Command } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CompleteGitHubOAuth,
  CompleteYouVersionImport,
  ConnectRouteBibleAccount,
  CopyToClipboard,
  DisconnectColdBackup,
  EnableColdBackupOAuthRepo,
  FetchColdBackupCommitDiff,
  FetchColdBackupHistory,
  getCachedBackupDiffSync,
  LinkObsidianFolder,
  LoadStudyTools,
  ManageConnectHandoff,
  ManageEmailIngest,
  PrefetchColdBackupDiffs,
  RefreshFollowedSpaces,
  ResolveAndFetchLibraryPack,
  SendAccountEdit,
  SignOutRouteBible,
  StartGitHubOAuth,
  StartRouteBibleSignIn,
  supportsLocalFolderSync,
  SyncObsidianFolder,
  UnlinkObsidianFolder,
} from "../storage";
import { parseRef } from "../core/bible";
import { accountProviderLabel, isRouteBibleHosted, resolveAccountOrigin } from "../core/account-sync";
import type { CompactDiffSummary, DiffLine, StyledDiffSegment } from "../core/diff";
import { sanitizeLayerFilename } from "../core/github-sync";
import { hasSemanticLeafChanges, orderDocument } from "../core/workspace";
import { parseDocument } from "../core/parser";
import { PRESETS } from "../core/presets";
import type { StudyTools } from "../study-tools-types";
import { getStudyTools } from "../study-tools-loader";
import {
  type AppCmd,
  type AppHandlerMap,
  appendCommitIfChanged,
  findFirstChapterInSource,
  I,
  icon,
  initialStreamFor,
  loadBooksForChapters,
  mapObsidianOutcome,
  markProgrammaticScroll,
  type Model,
  Msg,
  persistCmd,
  persistSourceCmds,
  renderRefLink,
  scrollToChapterCmd,
} from "./def";

const lineCountCache = new Map<string, number>();

function buildEmailVcardDataUri(address: string): string {
  const vcard = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "FN:Interleaf",
    `EMAIL;TYPE=INTERNET:${address}`,
    "NOTE:Email Bible notes, scans, voice memos, text PDFs, or .leaf files. Add +tag before @ or #tag in Subject.",
    "END:VCARD",
    "",
  ].join("\r\n");
  return `data:text/vcard;charset=utf-8,${encodeURIComponent(vcard)}`;
}

function countNonEmptyLinesCached(source: string): number {
  const hit = lineCountCache.get(source);
  if (hit !== undefined) return hit;
  let count = 0;
  let hasNonWs = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source.charCodeAt(i);
    if (ch === 10) {
      if (hasNonWs) count++;
      hasNonWs = false;
    } else if (ch !== 13 && ch !== 32 && ch !== 9) {
      hasNonWs = true;
    }
  }
  if (hasNonWs) count++;
  if (lineCountCache.size >= 128) {
    const oldest = lineCountCache.keys().next().value;
    if (oldest !== undefined) lineCountCache.delete(oldest);
  }
  lineCountCache.set(source, count);
  return count;
}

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

function fetchHistoryCmd(): AppCmd {
  return FetchColdBackupHistory.make().pipe(
    Command.map((res) =>
      Msg.ColdBackupHistoryLoaded({
        ok: res.ok,
        commits: [...res.commits],
        error: res.error,
      }),
    ),
  );
}

function mapColdBackupResult(
  fallbackBranch: string,
  fallbackPath: string,
) {
  return (res: {
    readonly ok: boolean;
    readonly status: {
      readonly connected: boolean;
      readonly owner: string | null;
      readonly repo: string | null;
      readonly branch: string;
      readonly path: string;
      readonly dirty: boolean;
      readonly lastBackedUpAt: number | null;
      readonly lastCommitSha: string | null;
      readonly nextBackupAt: number | null;
    } | null;
    readonly error: string | null;
  }) =>
    Msg.ColdBackupDone({
      ok: res.ok,
      connected: res.status?.connected ?? false,
      owner: res.status?.owner ?? null,
      repo: res.status?.repo ?? null,
      branch: res.status?.branch ?? fallbackBranch,
      path: res.status?.path ?? fallbackPath,
      dirty: res.status?.dirty ?? false,
      lastBackedUpAt: res.status?.lastBackedUpAt ?? null,
      lastCommitSha: res.status?.lastCommitSha ?? null,
      nextBackupAt: res.status?.nextBackupAt ?? null,
      error: res.error,
    });
}

interface ResolvedDiffSegment {
  readonly seg: StyledDiffSegment;
  readonly refCanonical: string | null;
  readonly refClass: string | null;
}

interface StyledDiffRow {
  readonly line: DiffLine;
  readonly segments: readonly ResolvedDiffSegment[];
}

interface StyledDiffHunk {
  readonly header: string;
  readonly rows: readonly StyledDiffRow[];
}

const styledHunkCache = new WeakMap<CompactDiffSummary, readonly StyledDiffHunk[]>();

function getStyledDiffHunks(
  tools: StudyTools | null,
  diffData: CompactDiffSummary,
): readonly StyledDiffHunk[] {
  const cached = styledHunkCache.get(diffData);
  if (cached) return cached;
  const styled: StyledDiffHunk[] = diffData.hunks.map((hunk) => ({
    header: hunk.header,
    rows: hunk.lines.map((dl) => {
      const segs = tools ? tools.styleLeafDiffLine(dl) : [];
      const resolved: ResolvedDiffSegment[] = segs.map((seg) => {
        if (seg.tokenKind === "anchor" && seg.text.startsWith("@")) {
          const parsedAnchor = parseRef(seg.text.slice(1));
          if (parsedAnchor) {
            return {
              seg,
              refCanonical: parsedAnchor.canonical,
              refClass: `tok-anchor tok-anchor-link${seg.changed ? " leaf-diff-inline" : ""}`,
            };
          }
        }
        if (seg.tokenKind === "ref") {
          const parsedRef = parseRef(seg.text);
          if (parsedRef) {
            return {
              seg,
              refCanonical: parsedRef.canonical,
              refClass: `tok-ref tok-ref-link${seg.changed ? " leaf-diff-inline" : ""}`,
            };
          }
        }
        return { seg, refCanonical: null, refClass: null };
      });
      return { line: dl, segments: resolved };
    }),
  }));
  if (tools) styledHunkCache.set(diffData, styled);
  return styled;
}

function renderLeafDiffBox(
  h: Html.H<Msg>,
  tools: StudyTools | null,
  diffData: CompactDiffSummary,
  keyPrefix: string,
  emptyText: string,
) {
  const styledHunks = getStyledDiffHunks(tools, diffData);
  return h.div.class("leaf-diff-box").children(
    ...(styledHunks.length === 0
      ? [h.div.class("leaf-diff-empty").children(emptyText)]
      : [
          ...styledHunks.flatMap((hunk, hi) => [
            h.div.key(`${keyPrefix}h:${hi}`).class("leaf-diff-hunk").children(hunk.header),
            ...hunk.rows.map(({ line: dl, segments }, li) =>
              h.div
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
                    ...(segments.length > 0
                      ? segments.map(({ seg, refCanonical, refClass }, si) => {
                          if (refCanonical && refClass) {
                            return renderRefLink(
                              h,
                              `${keyPrefix}s:${si}`,
                              refCanonical,
                              seg.text,
                              refClass,
                            );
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
                ),
            ),
          ]),
          ...(diffData.truncated > 0
            ? [
                h.div
                  .key(`${keyPrefix}trunc`)
                  .class("leaf-diff-empty")
                  .children(`… ${diffData.truncated} more changed lines`),
              ]
            : []),
        ]),
  );
}

export type SyncMsgTag =
  | "ObsidianLinkFolder"
  | "ObsidianSyncNow"
  | "ObsidianUnlinkFolder"
  | "ObsidianSyncDone"
  | "ToggleExportsSection"
  | "ColdBackupDisconnect"
  | "ColdBackupDone"
  | "ColdBackupHistoryLoaded"
  | "ToggleBackupCommitDiff"
  | "BackupCommitDiffLoaded"
  | "BackupDiffsPrefetched"
  | "AccountStartSignIn"
  | "AccountSignInFailed"
  | "AccountSignOut"
  | "AccountEventReceived"
  | "ToggleCommitDiff"
  | "OpenSyncPanel"
  | "VaultHydrated"
  | "GitHubStartOAuth"
  | "GitHubOAuthFailed"
  | "GitHubOAuthCompleted"
  | "GitHubSelectBackupRepo"
  | "GitHubCancelPicker"
  | "FollowedSpacesRefreshed"
  | "EmailIngestAction"
  | "EmailIngestUpdated"
  | "CopyEmailIngestAddress"
  | "ConnectHandoffAction"
  | "ConnectHandoffUpdated"
  | "CopyConnectHandoff";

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
  ToggleExportsSection: ($) => $.evolve({ exportsSectionOpen: !$.model.exportsSectionOpen }),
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
            lastCommitSha: null,
            nextBackupAt: null,
            error: res.error ?? null,
          }),
        ),
      ),
    ),
  ColdBackupDone: ($, { ok, connected, owner, repo, branch, path, lastBackedUpAt, lastCommitSha, error }) => {
    const step = $.evolve({
      coldBackupBusy: false,
      coldBackupConnected: connected,
      coldBackupOwner: owner,
      coldBackupRepo: repo,
      coldBackupBranch: branch ?? "main",
      coldBackupPath: path ?? "study.leaf",
      coldBackupLastAt: lastBackedUpAt,
      coldBackupLastCommitSha: lastCommitSha,
      coldBackupError: ok ? null : (error ?? "GitHub backup failed."),
      coldBackupCommits: connected ? [...$.model.coldBackupCommits] : [],
      coldBackupHistoryLoading: ok && connected,
      coldBackupHistoryLoaded: connected ? $.model.coldBackupHistoryLoaded : false,
      coldBackupLoadingDiffSha: connected ? $.model.coldBackupLoadingDiffSha : null,
      ghOAuthStep: "idle",
      ghRepos: [],
      ghError: null,
    });
    return ok && connected ? step.run(fetchHistoryCmd()) : step;
  },
  ColdBackupHistoryLoaded: ($, { ok, commits }) => {
    const nextCommits = ok ? [...commits] : [...$.model.coldBackupCommits];
    const missing = ok
      ? nextCommits
          .slice(0, 5)
          .filter((c) => !getCachedBackupDiffSync(c.sha))
          .map((c) => ({ sha: c.sha, parentSha: c.parentSha }))
      : [];
    const step = $.evolve({
      coldBackupHistoryLoading: false,
      coldBackupHistoryLoaded: true,
      coldBackupCommits: nextCommits,
      coldBackupDiffRev: $.model.coldBackupDiffRev + 1,
    });
    if (missing.length > 0 && $.model.coldBackupOwner && $.model.coldBackupRepo) {
      const repoKey = `${$.model.coldBackupOwner}/${$.model.coldBackupRepo}:${$.model.coldBackupPath}`;
      return step.run(
        PrefetchColdBackupDiffs.make({ repoKey, items: missing }).pipe(
          Command.map((count) => Msg.BackupDiffsPrefetched({ count })),
        ),
      );
    }
    return step;
  },
  BackupDiffsPrefetched: ($, { count }) =>
    count > 0 ? $.evolve({ coldBackupDiffRev: $.model.coldBackupDiffRev + 1 }) : $.model,
  ToggleBackupCommitDiff: ($, { sha, parentSha }) => {
    const key = `bk:${sha}`;
    if ($.model.expandedCommitId === key) {
      return $.evolve({ expandedCommitId: null, coldBackupLoadingDiffSha: null });
    }
    const cmds: AppCmd[] = [];
    if (!getStudyTools()) {
      cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    }
    if (getCachedBackupDiffSync(sha) !== null) {
      const step = $.evolve({ expandedCommitId: key, coldBackupLoadingDiffSha: null });
      return cmds.length > 0 ? step.run(...cmds) : step;
    }
    const repoKey = `${$.model.coldBackupOwner ?? ""}/${$.model.coldBackupRepo ?? ""}:${$.model.coldBackupPath}`;
    cmds.push(
      FetchColdBackupCommitDiff.make({ repoKey, sha, parentSha }).pipe(
        Command.map((res) => Msg.BackupCommitDiffLoaded(res)),
      ),
    );
    return $.evolve({
      expandedCommitId: key,
      coldBackupLoadingDiffSha: sha,
      coldBackupError: null,
    }).run(...cmds);
  },
  BackupCommitDiffLoaded: ($, { ok, sha, error }) => {
    const clearLoading = $.model.coldBackupLoadingDiffSha === sha ? null : $.model.coldBackupLoadingDiffSha;
    if (!ok) {
      return $.evolve({
        coldBackupLoadingDiffSha: clearLoading,
        expandedCommitId: $.model.expandedCommitId === `bk:${sha}` ? null : $.model.expandedCommitId,
        coldBackupError: error ?? "Could not load diff.",
      });
    }
    return $.evolve({
      coldBackupLoadingDiffSha: clearLoading,
      coldBackupDiffRev: $.model.coldBackupDiffRev + 1,
    });
  },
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
      coldBackupLastAt: null,
      coldBackupLastCommitSha: null,
      coldBackupBusy: false,
      coldBackupError: null,
      coldBackupCommits: [],
      coldBackupHistoryLoading: false,
      coldBackupHistoryLoaded: false,
      coldBackupDiffRev: 0,
      coldBackupLoadingDiffSha: null,
      emailIngestLoaded: false,
      emailIngestLoading: false,
      emailIngestBusy: false,
      emailIngestEnabled: false,
      emailIngestConfigured: false,
      emailIngestAddress: null,
      emailIngestCopied: false,
      emailIngestRecent: [],
      emailIngestError: null,
      connectHandoffBusy: false,
      connectHandoffSignInUrl: null,
      connectHandoffTerminalCommand: null,
      connectHandoffSshCommand: null,
      connectHandoffCopied: null,
      connectHandoffError: null,
      sshHost: null,
      sshKeysLoaded: false,
      sshKeys: [],
      ghOAuthStep: "idle",
      ghRepos: [],
      ghError: null,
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
      const shaChanged =
        Boolean(coldBackup?.connected) &&
        coldBackup?.lastCommitSha !== $.model.coldBackupLastCommitSha;
      const shouldRefreshHistory =
        Boolean(coldBackup?.connected) &&
        $.model.openPanel === "script" &&
        $.model.scriptTab === "history" &&
        (!$.model.coldBackupHistoryLoaded || shaChanged);

      const cbPatch = coldBackup
        ? {
            coldBackupConnected: coldBackup.connected,
            coldBackupOwner: coldBackup.owner,
            coldBackupRepo: coldBackup.repo,
            coldBackupBranch: coldBackup.branch,
            coldBackupPath: coldBackup.path,
            coldBackupLastAt: coldBackup.lastBackedUpAt,
            coldBackupLastCommitSha: coldBackup.lastCommitSha,
            coldBackupError: coldBackup.lastError,
            ...(!coldBackup.connected
              ? {
                  coldBackupCommits: [],
                  coldBackupHistoryLoaded: false,
                  coldBackupHistoryLoading: false,
                  coldBackupLoadingDiffSha: null,
                }
              : shouldRefreshHistory
                ? { coldBackupHistoryLoading: true }
                : {}),
          }
        : {};
      const extraCmds: AppCmd[] = shouldRefreshHistory ? [fetchHistoryCmd()] : [];

      const hasLeafContent = (src: string): boolean => {
        const parsed = parseDocument(src);
        return parsed.artifacts.length > 0 || parsed.chains.length > 0 || parsed.rules.length > 0;
      };
      const isUserStudy = !PRESETS.some((p) => p.id === $.model.presetId);
      const localHasContent = isUserStudy && hasLeafContent($.model.source);
      const serverHasContent = hasLeafContent(source);

      // 1. Never overwrite a non-empty local study with an empty cloud `.leaf` header.
      // 2. On fresh OAuth sign-in, if BOTH local and cloud have content and differ, union-merge instead of wiping local.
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
          ...extraCmds,
        );
      }

      // Never wipe local invalid syntax when cloud sync echoes or pushes a canonicalized snapshot,
      // even after the user has swapped back to Reader view.
      const localHasSyntaxErrors = parseDocument($.model.source).diagnostics.some(
        (d) => d.severity === "error",
      );
      const changed = !self && !localHasSyntaxErrors && hasSemanticLeafChanges($.model.source, source);
      const nextCommits =
        changed && localHasContent
          ? appendCommitIfChanged($.model.commits, "Study update", $.model.source, $.model.layers)
          : $.model.commits;
      let nextSyncedSource = source;
      if (changed && $.model.orderMode !== "canonical") {
        try {
          nextSyncedSource = orderDocument(source, $.model.orderMode);
        } catch {
          // Keep incoming canonical source if WASM hasn't booted yet
        }
      }
      const nextModel = changed
        ? {
            ...$.model,
            ...cbPatch,
            source: nextSyncedSource,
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
      const cmds: AppCmd[] = [...(changed ? [persistCmd(nextModel)] : []), ...extraCmds];
      return cmds.length > 0 ? $.set(nextModel).run(...cmds) : $.set(nextModel);
    }
    return $.model;
  },
  ToggleCommitDiff: ($, { id }) =>
    $.evolve({ expandedCommitId: $.model.expandedCommitId === id ? null : id }),
  OpenSyncPanel: ($) => {
    const cmds: AppCmd[] = [];
    if (!getStudyTools()) cmds.push(LoadStudyTools.make().pipe(Command.map(() => Msg.DataHydrated())));
    const shouldFetchHistory = $.model.coldBackupConnected && !$.model.coldBackupHistoryLoading;
    if (shouldFetchHistory) cmds.push(fetchHistoryCmd());
    const shouldFetchEmail =
      Boolean($.model.accountUserId) && !$.model.emailIngestLoaded && !$.model.emailIngestLoading;
    const shouldFetchSshKeys =
      Boolean($.model.accountUserId) && !$.model.sshKeysLoaded && !$.model.connectHandoffBusy;
    if (shouldFetchEmail) {
      cmds.push(
        ManageEmailIngest.make({ action: "get" }).pipe(
          Command.map((res) =>
            Msg.EmailIngestUpdated({
              ok: res.ok,
              enabled: res.enabled,
              configured: res.configured,
              address: res.address,
              recent: [...res.recent],
              error: res.error,
            }),
          ),
        ),
      );
    }
    if (shouldFetchSshKeys) {
      cmds.push(
        ManageConnectHandoff.make({ action: "list" }).pipe(
          Command.map((res) =>
            Msg.ConnectHandoffUpdated({
              action: res.action,
              ok: res.ok,
              signInUrl: res.signInUrl,
              terminalCommand: res.terminalCommand,
              sshHost: res.sshHost,
              sshCommand: res.sshCommand,
              keys: res.keys ? [...res.keys] : null,
              error: res.error,
            }),
          ),
        ),
      );
    }
    const step = $.evolve({
      openPanel: "script",
      scriptTab: "history",
      ghError: null,
      ...(shouldFetchHistory ? { coldBackupHistoryLoading: true } : {}),
      ...(shouldFetchEmail ? { emailIngestLoading: true } : {}),
    });
    return cmds.length > 0 ? step.run(...cmds) : step;
  },
  EmailIngestAction: ($, { action }) => {
    if (!$.model.accountUserId || $.model.emailIngestBusy) return $.model;
    return $.evolve({
      emailIngestLoading: action === "get",
      emailIngestBusy: action !== "get",
      emailIngestCopied: false,
      emailIngestError: null,
    }).run(
      ManageEmailIngest.make({ action }).pipe(
        Command.map((res) =>
          Msg.EmailIngestUpdated({
            ok: res.ok,
            enabled: res.enabled,
            configured: res.configured,
            address: res.address,
            recent: [...res.recent],
            error: res.error,
          }),
        ),
      ),
    );
  },
  EmailIngestUpdated: ($, { ok, enabled, configured, address, recent, error }) => {
    if (!ok) {
      return $.evolve({
        emailIngestLoading: false,
        emailIngestBusy: false,
        emailIngestError: error ?? "Email-to-.leaf request failed.",
      });
    }
    return $.evolve({
      emailIngestLoaded: true,
      emailIngestLoading: false,
      emailIngestBusy: false,
      emailIngestEnabled: enabled,
      emailIngestConfigured: configured,
      emailIngestAddress: address,
      emailIngestRecent: [...recent],
      emailIngestError: null,
    });
  },
  CopyEmailIngestAddress: ($) => {
    const addr = $.model.emailIngestAddress;
    if (!addr) return $.model;
    return $.evolve({ emailIngestCopied: true }).run(CopyToClipboard.make({ text: addr }));
  },
  ConnectHandoffAction: ($, { action, fp }) => {
    if (!$.model.accountUserId || $.model.connectHandoffBusy) return $.model;
    return $.evolve({
      connectHandoffBusy: true,
      connectHandoffCopied: null,
      connectHandoffError: null,
    }).run(
      ManageConnectHandoff.make({ action, ...(fp ? { fp } : {}) }).pipe(
        Command.map((res) =>
          Msg.ConnectHandoffUpdated({
            action: res.action,
            ok: res.ok,
            signInUrl: res.signInUrl,
            terminalCommand: res.terminalCommand,
            sshHost: res.sshHost,
            sshCommand: res.sshCommand,
            keys: res.keys ? [...res.keys] : null,
            error: res.error,
          }),
        ),
      ),
    );
  },
  ConnectHandoffUpdated: ($, { action, ok, signInUrl, terminalCommand, sshHost, sshCommand, keys, error }) => {
    if (!ok) {
      return $.evolve({
        connectHandoffBusy: false,
        sshKeysLoaded: action === "list" ? true : $.model.sshKeysLoaded,
        connectHandoffError: error ?? "Quick Connect request failed.",
      });
    }
    return $.evolve({
      connectHandoffBusy: false,
      connectHandoffError: null,
      sshHost: sshHost ?? $.model.sshHost,
      ...(action === "create"
        ? {
            connectHandoffSignInUrl: signInUrl,
            connectHandoffTerminalCommand: terminalCommand,
            connectHandoffSshCommand: sshCommand,
            connectHandoffCopied: null,
          }
        : {}),
      ...(keys !== null
        ? {
            sshKeysLoaded: true,
            sshKeys: [...keys],
          }
        : {}),
    });
  },
  CopyConnectHandoff: ($, { target }) => {
    const text =
      target === "terminal"
        ? $.model.connectHandoffTerminalCommand
        : target === "ssh"
          ? $.model.connectHandoffSshCommand ?? ($.model.sshHost ? `ssh ${$.model.sshHost}` : null)
          : $.model.connectHandoffSignInUrl;
    if (!text) return $.model;
    return $.evolve({ connectHandoffCopied: target }).run(CopyToClipboard.make({ text }));
  },
  VaultHydrated: ($, {
    source,
    primaryEnabled,
    rawCanonicalCursor,
    layers,
    commits,
    oauthEnabled,
    obsidianFolder,
    account,
    accountJustSignedIn,
    accountError,
    oauthCode,
    oauthInstallationId,
    oauthError,
    yvOAuthEnabled,
    yvCallback,
    yvError,
  }) => {
    const nextSource = source && source.trim() ? source : $.model.source;
    const rawHydratedLayers = layers.length > 0 ? [...layers] : [...$.model.layers];
    const pendingLayerName = $.model.pendingOpenLayer
      ? sanitizeLayerFilename($.model.pendingOpenLayer)
      : null;
    const matchedPendingLayer = pendingLayerName
      ? rawHydratedLayers.find((l) => sanitizeLayerFilename(l.name) === pendingLayerName)
      : undefined;
    const nextLayers = matchedPendingLayer
      ? rawHydratedLayers.map((l) => ({ ...l, enabled: l.id === matchedPendingLayer.id }))
      : rawHydratedLayers;
    const hydratedPrimaryEnabled =
      primaryEnabled === false && nextLayers.some((l) => l.enabled)
        ? false
        : primaryEnabled === true
          ? true
          : $.model.primaryEnabled;
    const nextPrimaryEnabled = matchedPendingLayer ? false : hydratedPrimaryEnabled;
    const nextRawCanonicalCursor =
      $.model.rawCanonicalCursor === null &&
      typeof rawCanonicalCursor === "number" &&
      Number.isFinite(rawCanonicalCursor)
        ? Math.max(0, Math.floor(rawCanonicalCursor))
        : $.model.rawCanonicalCursor;
    const currentBook = $.model.currentChapter.split(".")[0]?.toUpperCase() || "";
    const jumpChap = matchedPendingLayer
      ? findFirstChapterInSource(matchedPendingLayer.source, currentBook)
      : null;
    const nextVisibleChapters = jumpChap ? initialStreamFor(jumpChap) : $.model.visibleChapters;
    const nextCommits = commits.length > $.model.commits.length ? [...commits] : [...$.model.commits];
    const obsName = obsidianFolder?.folderName ?? $.model.obsFolderName;
    const obsSyncedAt = obsidianFolder?.lastSyncedAt ?? $.model.obsLastSyncedAt;
    const cmds: AppCmd[] = [];
    if (jumpChap) {
      if ($.model.viewMode === "reader") {
        markProgrammaticScroll();
        cmds.push(scrollToChapterCmd(jumpChap, nextVisibleChapters));
      }
      cmds.push(...loadBooksForChapters(nextVisibleChapters, $.model.translation));
    }
    if (account) {
      cmds.push(ConnectRouteBibleAccount.make());
    }
    const followedTargets = nextLayers
      .filter((l): l is typeof l & { readonly feedUrl: string } => Boolean(l.feedUrl))
      .map((l) => ({ id: l.id, feedUrl: l.feedUrl, feedEtag: l.feedEtag ?? null }));
    if (followedTargets.length > 0) {
      cmds.push(
        RefreshFollowedSpaces.make({ targets: followedTargets }).pipe(
          Command.map((res) => Msg.FollowedSpacesRefreshed({ updates: [...res.updates] })),
        ),
      );
    }
    const pendingLibrary = $.model.pendingLibraryPack;
    if (pendingLibrary) {
      cmds.push(
        ResolveAndFetchLibraryPack.make({
          packId: pendingLibrary.packId,
          book: pendingLibrary.book,
          mode: pendingLibrary.mode,
        }).pipe(Command.map((res) => Msg.LibraryPackDownloaded(res))),
      );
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
        ghOAuthEnabled: oauthEnabled,
        ghOAuthStep: "connecting",
        ghError: null,
        yvOAuthEnabled,
        yvImporting: false,
        openPanel: "script",
        scriptTab: "history",
      }).run(...cmds);
    }

    if (yvCallback) {
      cmds.push(
        CompleteYouVersionImport.make({
          code: yvCallback.code,
          codeVerifier: yvCallback.codeVerifier,
          redirectUri: yvCallback.redirectUri,
          grantedPermissions: [...yvCallback.grantedPermissions],
        }).pipe(
          Command.map((res) =>
            Msg.YouVersionImportCompleted({
              ok: res.ok,
              filename: res.filename,
              jsonText: res.jsonText,
              error: res.error,
              details: [...res.details],
              warnings: [...res.warnings],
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
        ghOAuthEnabled: oauthEnabled,
        ghOAuthStep: "idle",
        ghError: oauthError,
        yvOAuthEnabled,
        yvImporting: true,
        importError: null,
        pendingImport: null,
        pasteImportOpen: false,
        openPanel: "script",
        scriptTab: "source",
      }).run(...cmds);
    }

    const yvImportErr = yvError
      ? {
          filename: "youversion-account.json",
          format: "youversion-oauth",
          error: yvError,
          hint: "Try connecting YouVersion again, or paste/upload a YouVersion export.",
          warnings: [] as string[],
        }
      : $.model.importError;

    const fallbackStep = $.evolve({
      source: nextSource,
      primaryEnabled: nextPrimaryEnabled,
      rawCanonicalCursor: nextRawCanonicalCursor,
      pendingOpenLayer: null,
      pendingLibraryPack: null,
      ...(pendingLibrary ? { libraryDownloadingId: pendingLibrary.packId } : {}),
      layers: nextLayers,
      ...(jumpChap
        ? {
            currentChapter: jumpChap,
            streamAnchorChapter: jumpChap,
            visibleChapters: nextVisibleChapters,
          }
        : {}),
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
      ghOAuthStep: "idle",
      ghError: oauthError,
      yvOAuthEnabled,
      yvImporting: false,
      importError: yvImportErr,
      openPanel: oauthError || yvError ? "script" : $.model.openPanel,
      scriptTab: oauthError ? "history" : yvError ? "source" : $.model.scriptTab,
    });
    return cmds.length > 0 ? fallbackStep.run(...cmds) : fallbackStep;
  },
  GitHubStartOAuth: ($, { intent }) =>
    $.evolve({ ghError: null, coldBackupError: null }).run(
      StartGitHubOAuth.make({ intent }).pipe(
        Command.map((res) => (res.error ? Msg.GitHubOAuthFailed({ error: res.error }) : Msg.Noop())),
      ),
    ),
  GitHubOAuthFailed: ($, { error }) =>
    $.evolve({ ghOAuthStep: "idle", ghError: error }),
  GitHubOAuthCompleted: ($, { ok, login, repos, error }) => {
    if (!ok || !login) {
      return $.evolve({
        ghOAuthStep: "idle",
        ghError: error ?? "Could not complete GitHub sign-in.",
      });
    }
    if (!$.model.accountUserId) {
      return $.evolve({
        ghOAuthStep: "idle",
        ghError: isRouteBibleHosted()
          ? "Sign in with route.bible first to enable automatic GitHub backup."
          : "Sign in first to enable automatic GitHub backup.",
      });
    }
    // Single-repo GitHub App happy path: immediately connect automatic incremental backup!
    if (repos.length === 1) {
      const single = repos[0];
      return $.evolve({
        coldBackupBusy: true,
        coldBackupError: null,
        ghOAuthStep: "connecting",
        ghLogin: login,
        ghRepos: [...repos],
        ghError: null,
      }).run(
        EnableColdBackupOAuthRepo.make({
          repoSlug: single.fullName,
          branch: single.defaultBranch,
          path: "study.leaf",
        }).pipe(Command.map(mapColdBackupResult(single.defaultBranch, "study.leaf"))),
      );
    }
    return $.evolve({
      ghOAuthStep: "picking_repo",
      ghLogin: login,
      ghRepos: [...repos],
      ghError: null,
    });
  },
  GitHubSelectBackupRepo: ($, { fullName, branch }) => {
    if (!$.model.accountUserId) {
      return $.evolve({
        ghOAuthStep: "idle",
        ghError: isRouteBibleHosted()
          ? "Sign in with route.bible first to enable automatic GitHub backup."
          : "Sign in first to enable automatic GitHub backup.",
      });
    }
    const cleanBranch = branch.trim() || "main";
    return $.evolve({
      coldBackupBusy: true,
      coldBackupError: null,
      ghOAuthStep: "connecting",
      ghError: null,
    }).run(
      EnableColdBackupOAuthRepo.make({
        repoSlug: fullName,
        branch: cleanBranch,
        path: "study.leaf",
      }).pipe(Command.map(mapColdBackupResult(cleanBranch, "study.leaf"))),
    );
  },
  GitHubCancelPicker: ($) =>
    $.evolve({
      ghOAuthStep: "idle",
      ghRepos: [],
      ghError: null,
    }),
  FollowedSpacesRefreshed: ($, { updates }) => {
    if (updates.length === 0) return $.model;
    const byId = new Map(updates.map((u) => [u.id, u]));
    let anyChanged = false;
    const nextLayers = $.model.layers.map((l) => {
      const upd = byId.get(l.id);
      if (!upd) return l;
      if (upd.source === l.source && (upd.etag ?? undefined) === l.feedEtag) return l;
      anyChanged = true;
      return {
        ...l,
        source: upd.source,
        ...(upd.etag ? { feedEtag: upd.etag } : {}),
        feedSyncedAt: upd.syncedAt,
      };
    });
    if (!anyChanged) return $.model;
    const patch = { layers: nextLayers, dataRev: $.model.dataRev + 1 };
    return $.evolve(patch).run(persistCmd({ ...$.model, ...patch }));
  },
};

export function renderSyncHistoryTab(
  h: Html.H<Msg>,
  model: Model,
  tools: StudyTools | null,
) {
  const canFolderSync = supportsLocalFolderSync();
  const coldRepoUrl =
    model.coldBackupOwner && model.coldBackupRepo
      ? `https://github.com/${model.coldBackupOwner}/${model.coldBackupRepo}/blob/${encodeURIComponent(model.coldBackupBranch)}/${model.coldBackupPath}`
      : null;
  const coldStatusLabel = model.coldBackupError
    ? "Error"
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

  return h.div.class("drawer-panel-col history-col").children(
    h.div.class("history-top").children(
      // 1. Primary Account (DO Live Sync) & Automatic GitHub Backup card
      h.div.class("local-backup-card").children(
        model.accountUserId
          ? h.div.class("room-active-col").children(
              h.div.class("sync-bar-head").children(
                h.span.class("sync-local-label").children(
                  h.span.class(
                    "local-status-dot",
                    model.accountStatus !== "connected" && "is-warn",
                  ),
                  h.span.children(model.accountUserName || accountProviderLabel()),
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
                ...(isRouteBibleHosted()
                  ? [
                      h.a
                        .class("sync-link-btn")
                        .attr("href", "https://route.bible/schedule")
                        .attr("target", "_blank")
                        .attr("rel", "noreferrer")
                        .children("Schedule", icon(h, I.arrowUpRight, 11)),
                      h.span.class("sync-sep").children("·"),
                    ]
                  : []),
                h.a
                  .class("sync-link-btn")
                  .attr(
                    "href",
                    isRouteBibleHosted()
                      ? "https://route.bible/account"
                      : `${resolveAccountOrigin()}/account`,
                  )
                  .attr("target", "_blank")
                  .attr("rel", "noreferrer")
                  .children("Account", icon(h, I.arrowUpRight, 11)),
                h.span.class("sync-sep").children("·"),
                h.button
                  .class("sync-link-btn")
                  .attr("type", "button")
                  .on("click", Msg.AccountSignOut())
                  .children("Sign out"),
              ),
              // Automatic one-way GitHub backup (UserLeafDO.alarm())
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
                            `${model.coldBackupOwner}/${model.coldBackupRepo}`,
                            icon(h, I.arrowUpRight, 11),
                          ),
                        h.span
                          .class(
                            "sync-pill",
                            model.coldBackupError ? "is-warn" : "is-ok",
                          )
                          .children(coldStatusLabel),
                      ),
                      h.div.class("sync-micro-row").children(
                        model.coldBackupError
                          ? h.button
                              .class("sync-link-btn")
                              .attr("type", "button")
                              .on("click", Msg.GitHubStartOAuth({ intent: "signin" }))
                              .children("Reconnect")
                          : h.span.class("sync-micro-hint").children("Automatic backup"),
                        h.span.class("sync-sep").children("·"),
                        h.button
                          .class("sync-link-btn")
                          .attr("type", "button")
                          .on("click", Msg.ColdBackupDisconnect())
                          .children("Disconnect"),
                      ),
                    )
                  : model.ghOAuthStep === "connecting" || model.coldBackupBusy
                    ? h.div.class("sync-bar-head").children(
                        h.span.class("obs-meta").children("GitHub backup"),
                        h.span.class("sync-micro-hint").children("Connecting…"),
                      )
                    : model.ghOAuthStep === "picking_repo"
                      ? h.div.class("sync-setup").children(
                          h.span.class("obs-meta").children(
                            model.ghRepos.length > 0
                              ? "Pick a repository for automatic backup"
                              : "Choose a repository on GitHub",
                          ),
                          model.ghRepos.length > 0
                            ? h.div.class("sync-repo-list").children(
                                ...model.ghRepos.slice(0, 12).map((r) =>
                                  h.button
                                    .key(`ghr:${r.fullName}`)
                                    .class("import-tag-chip")
                                    .attr("type", "button")
                                    .on(
                                      "click",
                                      Msg.GitHubSelectBackupRepo({
                                        fullName: r.fullName,
                                        branch: r.defaultBranch,
                                      }),
                                    )
                                    .children(r.fullName),
                                ),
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
                                  .children("New repo", icon(h, I.arrowUpRight, 11)),
                              ),
                          h.div.class("sync-micro-row").children(
                            model.ghRepos.length > 0
                              ? h.button
                                  .class("sync-link-btn")
                                  .attr("type", "button")
                                  .on("click", Msg.GitHubStartOAuth({ intent: "install" }))
                                  .children("Other repo")
                              : null,
                            model.ghRepos.length > 0 ? h.span.class("sync-sep").children("·") : null,
                            model.ghRepos.length > 0
                              ? h.a
                                  .class("sync-link-btn")
                                  .attr("href", "https://github.com/new?name=bible-study&visibility=private")
                                  .attr("target", "_blank")
                                  .attr("rel", "noreferrer")
                                  .children("New repo", icon(h, I.arrowUpRight, 11))
                              : null,
                            model.ghRepos.length > 0 ? h.span.class("sync-sep").children("·") : null,
                            h.button
                              .class("sync-link-btn")
                              .attr("type", "button")
                              .on("click", Msg.GitHubCancelPicker())
                              .children("Cancel"),
                          ),
                        )
                      : h.div.class("sync-bar-head").children(
                          h.span.class("obs-meta").children("GitHub backup"),
                          model.ghOAuthEnabled
                            ? h.button
                                .class("drop-pill")
                                .attr("type", "button")
                                .on("click", Msg.GitHubStartOAuth({ intent: "signin" }))
                                .children("Connect")
                            : h.span.class("sync-micro-hint").children("Unavailable"),
                        ),
                model.coldBackupError || model.ghError
                  ? h.div.class("sync-error").children(
                      h.span.children(model.coldBackupError ?? model.ghError ?? ""),
                    )
                  : null,
              ),
              // Email-to-.leaf capability ingest address
              h.div.class("cold-backup-row email-ingest-row").children(
                model.emailIngestEnabled
                  ? h.div.class("room-active-col").children(
                      h.div.class("sync-bar-head").children(
                        h.span.class("obs-meta email-ingest-label").children(
                          icon(h, I.mail, 13),
                          "Email-to-.leaf",
                        ),
                        h.span.class("email-ingest-head-right").children(
                          h.span
                            .class(
                              "sync-pill",
                              model.emailIngestConfigured && model.emailIngestAddress ? "is-ok" : "is-warn",
                            )
                            .children(
                              model.emailIngestConfigured && model.emailIngestAddress ? "Active" : "Setup",
                            ),
                          h.button
                            .class("space-row-export")
                            .attr("type", "button")
                            .attr("disabled", model.emailIngestLoading ? "true" : undefined)
                            .attr("aria-label", "Refresh email activity")
                            .attr("title", "Refresh activity")
                            .on("click", Msg.EmailIngestAction({ action: "get" }))
                            .children(icon(h, I.refresh, 11)),
                        ),
                      ),
                      model.emailIngestAddress
                        ? h.div.class("email-ingest-addr-row").children(
                            h.code
                              .class("email-ingest-addr")
                              .attr(
                                "title",
                                `${model.emailIngestAddress} (add +tag before @ or #tag in Subject)`,
                              )
                              .children(model.emailIngestAddress),
                            h.div.class("email-ingest-actions").children(
                              h.button
                                .class("space-row-export")
                                .attr("type", "button")
                                .attr("aria-label", "Copy Email-to-.leaf address")
                                .attr("title", model.emailIngestCopied ? "Copied" : "Copy address")
                                .on("click", Msg.CopyEmailIngestAddress())
                                .children(icon(h, model.emailIngestCopied ? I.check : I.copy, 12)),
                              h.a
                                .class("space-row-export")
                                .attr(
                                  "href",
                                  `mailto:${encodeURIComponent(model.emailIngestAddress)}?subject=${encodeURIComponent("Study Notes")}`,
                                )
                                .attr("aria-label", "Open in Mail")
                                .attr("title", "Open in Mail")
                                .children(icon(h, I.paperPlane, 12)),
                              h.a
                                .class("space-row-export")
                                .attr("href", buildEmailVcardDataUri(model.emailIngestAddress))
                                .attr("download", "Interleaf.vcf")
                                .attr("aria-label", "Save Contact")
                                .attr("title", "Save Contact (.vcf)")
                                .children(icon(h, I.userPlus, 12)),
                              h.button
                                .class("space-row-export")
                                .attr("type", "button")
                                .attr("disabled", model.emailIngestBusy ? "true" : undefined)
                                .attr("aria-label", "Rotate Email-to-.leaf address")
                                .attr("title", "Rotate address")
                                .on("click", Msg.EmailIngestAction({ action: "enable" }))
                                .children(icon(h, I.refresh, 12)),
                              h.button
                                .class("space-row-remove")
                                .attr("type", "button")
                                .attr("disabled", model.emailIngestBusy ? "true" : undefined)
                                .attr("aria-label", "Disable Email-to-.leaf")
                                .attr("title", "Disable")
                                .on("click", Msg.EmailIngestAction({ action: "disable" }))
                                .children(icon(h, I.trash, 12)),
                            ),
                          )
                        : h.div.class("sync-micro-row").children(
                            h.span.class("sync-micro-hint").children("Inbound Email Routing not configured"),
                            h.span.class("sync-sep").children("·"),
                            h.button
                              .class("sync-link-btn")
                              .attr("type", "button")
                              .on("click", Msg.EmailIngestAction({ action: "disable" }))
                              .children("Disable"),
                          ),
                      model.emailIngestAddress
                        ? h.div.class("email-ingest-guide").children(
                            h.div.class("email-ingest-guide-row").children(
                              h.span.class("email-ingest-guide-k").children("Send"),
                              h.span
                                .class("email-ingest-guide-v")
                                .children("Text · Photos · Voice · Text PDF · .leaf · .rmdoc · .note"),
                            ),
                            h.div.class("email-ingest-guide-row").children(
                              h.span.class("email-ingest-guide-k").children("Tag"),
                              h.span
                                .class("email-ingest-guide-v")
                                .children("+tag before @ or #tag in Subject · arrives proposed"),
                            ),
                          )
                        : null,
                      model.emailIngestRecent.length > 0
                        ? (() => {
                            const ev = model.emailIngestRecent[0]!;
                            const badgeText =
                              ev.status === "ingested"
                                ? ev.added > 0
                                  ? `+${ev.added}`
                                  : "saved"
                                : ev.status === "duplicate"
                                  ? "dup"
                                  : ev.detail || ev.status;
                            return h.div.class("email-ingest-recent").children(
                              h.span.class("email-ingest-recent-age").children(formatSyncTimeAgo(ev.at)),
                              h.span.class("email-ingest-recent-subj").children(ev.subject || "Email"),
                              h.span
                                .class(
                                  "email-ingest-recent-status",
                                  ev.status === "ingested"
                                    ? "is-ok"
                                    : ev.status === "duplicate"
                                      ? ""
                                      : "is-err",
                                )
                                .attr("title", ev.detail ?? "")
                                .children(badgeText),
                            );
                          })()
                        : null,
                    )
                  : h.div.class("room-active-col").children(
                      h.div.class("sync-bar-head").children(
                        h.span.class("obs-meta email-ingest-label").children(
                          icon(h, I.mail, 13),
                          "Email-to-.leaf",
                        ),
                        model.emailIngestLoading
                          ? h.span.class("sync-micro-hint").children("Loading…")
                          : !model.emailIngestLoaded || model.emailIngestConfigured
                            ? h.button
                                .class("drop-pill")
                                .attr("type", "button")
                                .attr("disabled", model.emailIngestBusy ? "true" : undefined)
                                .on("click", Msg.EmailIngestAction({ action: "enable" }))
                                .children(model.emailIngestBusy ? "Enabling…" : "Enable")
                            : h.span.class("sync-micro-hint").children("Unavailable"),
                      ),
                      h.span
                        .class("email-ingest-lead")
                        .children("Email notes, scans, voice memos, text PDFs, or .leaf files straight to your study."),
                    ),
                model.emailIngestError
                  ? h.div.class("sync-error").children(h.span.children(model.emailIngestError))
                  : null,
              ),
              // Quick Connect: single-use 10-min sign-in link & one-command SSH pairing
              h.div.class("cold-backup-row email-ingest-row").children(
                h.div.class("room-active-col").children(
                  h.div.class("sync-bar-head").children(
                    h.span.class("obs-meta email-ingest-label").children(
                      icon(h, I.link, 13),
                      "Quick Connect",
                    ),
                    h.button
                      .class("drop-pill")
                      .attr("type", "button")
                      .attr("disabled", model.connectHandoffBusy ? "true" : undefined)
                      .on("click", Msg.ConnectHandoffAction({ action: "create" }))
                      .children(
                        model.connectHandoffBusy
                          ? "Creating…"
                          : model.connectHandoffSignInUrl
                            ? "New link"
                            : "Create link",
                      ),
                  ),
                  model.connectHandoffTerminalCommand
                    ? h.div.class("email-ingest-addr-row").children(
                        h.span.class("email-ingest-guide-k").children("Terminal"),
                        h.code
                          .class("email-ingest-addr")
                          .attr("title", "Paste in any Mac/Linux terminal (10-min single-use)")
                          .children(model.connectHandoffTerminalCommand),
                        h.div.class("email-ingest-actions").children(
                          h.button
                            .class("space-row-export")
                            .attr("type", "button")
                            .attr("aria-label", "Copy terminal command")
                            .attr("title", model.connectHandoffCopied === "terminal" ? "Copied" : "Copy terminal command")
                            .on("click", Msg.CopyConnectHandoff({ target: "terminal" }))
                            .children(icon(h, model.connectHandoffCopied === "terminal" ? I.check : I.copy, 12)),
                        ),
                      )
                    : null,
                  model.connectHandoffSignInUrl
                    ? h.div.class("email-ingest-addr-row").children(
                        h.span.class("email-ingest-guide-k").children("Browser"),
                        h.code
                          .class("email-ingest-addr")
                          .attr("title", "Single-use browser sign-in link (10 min)")
                          .children(model.connectHandoffSignInUrl),
                        h.div.class("email-ingest-actions").children(
                          h.button
                            .class("space-row-export")
                            .attr("type", "button")
                            .attr("aria-label", "Copy sign-in link")
                            .attr("title", model.connectHandoffCopied === "link" ? "Copied" : "Copy sign-in link")
                            .on("click", Msg.CopyConnectHandoff({ target: "link" }))
                            .children(icon(h, model.connectHandoffCopied === "link" ? I.check : I.copy, 12)),
                        ),
                      )
                    : null,
                  model.connectHandoffSshCommand || (model.sshHost && model.sshKeys.length > 0)
                    ? h.div.class("email-ingest-addr-row").children(
                        h.span.class("email-ingest-guide-k").children("SSH"),
                        h.code
                          .class("email-ingest-addr")
                          .attr(
                            "title",
                            model.connectHandoffSshCommand
                              ? "One-command SSH (pairs your SSH key on connect)"
                              : "SSH into your live .leaf & Spaces",
                          )
                          .children(model.connectHandoffSshCommand ?? `ssh ${model.sshHost}`),
                        h.div.class("email-ingest-actions").children(
                          h.button
                            .class("space-row-export")
                            .attr("type", "button")
                            .attr("aria-label", "Copy SSH command")
                            .attr("title", model.connectHandoffCopied === "ssh" ? "Copied" : "Copy SSH command")
                            .on("click", Msg.CopyConnectHandoff({ target: "ssh" }))
                            .children(icon(h, model.connectHandoffCopied === "ssh" ? I.check : I.copy, 12)),
                        ),
                      )
                    : null,
                  !model.connectHandoffTerminalCommand && !model.connectHandoffSignInUrl && model.sshKeys.length === 0
                    ? h.span
                        .class("email-ingest-lead")
                        .children("One-command terminal editor or instant browser sign-in (10-min single-use).")
                    : null,
                  ...model.sshKeys.map((k) =>
                    h.div.key(`ssh:${k.fp}`).class("email-ingest-recent").children(
                      h.span.class("email-ingest-recent-subj").attr("title", k.fp).children(k.label || "SSH key"),
                      h.span.class("email-ingest-recent-age").children(k.fp.slice(0, 18)),
                      h.button
                        .class("space-row-remove")
                        .attr("type", "button")
                        .attr("disabled", model.connectHandoffBusy ? "true" : undefined)
                        .attr("aria-label", `Revoke SSH key ${k.label}`)
                        .attr("title", "Revoke SSH key")
                        .on("click", Msg.ConnectHandoffAction({ action: "revoke", fp: k.fp }))
                        .children(icon(h, I.close, 11)),
                    ),
                  ),
                ),
                model.connectHandoffError
                  ? h.div.class("sync-error").children(h.span.children(model.connectHandoffError))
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

      // 2. Quiet collapsed disclosure for Local / Obsidian folder bridge
      h.div.class("exports-disclosure-card", model.exportsSectionOpen && "is-open").children(
        h.button
          .class("exports-disclosure-btn")
          .attr("type", "button")
          .attr("aria-expanded", model.exportsSectionOpen ? "true" : "false")
          .on("click", Msg.ToggleExportsSection())
          .children(
            h.span.class("exports-disclosure-lbl").children("Local folder"),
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
                          .class("space-row-export", model.obsSyncing && "is-spinning")
                          .attr("type", "button")
                          .attr("aria-label", model.obsSyncing ? "Syncing folder" : "Sync local folder now")
                          .attr("title", model.obsSyncing ? "Syncing…" : "Sync local folder now")
                          .on("click", Msg.ObsidianSyncNow())
                          .children(icon(h, I.refresh, 13)),
                        h.button
                          .class("space-row-remove")
                          .attr("type", "button")
                          .attr("aria-label", "Unlink local folder")
                          .attr("title", "Unlink local folder")
                          .on("click", Msg.ObsidianUnlinkFolder())
                          .children(icon(h, I.close, 13)),
                      ),
                    )
                  : canFolderSync
                    ? h.div.class("sync-bar-head").children(
                        h.span.class("obs-meta").children("Obsidian / folder"),
                        h.button
                          .class("drop-pill")
                          .attr("type", "button")
                          .on("click", Msg.ObsidianLinkFolder())
                          .children(model.obsSyncing ? "Syncing…" : "Link…"),
                      )
                    : h.div.class("obs-meta").children("CLI: interleaf sync study.leaf ./vault"),
                model.obsError
                  ? h.div.class("sync-error").children(h.span.children(model.obsError))
                  : null,
              ),
            )
          : null,
      ),
    ),

    // 3. Strictly read-only History Log
    h.div.class("history-list").children(
      ...(model.coldBackupConnected
        ? model.coldBackupCommits.length > 0
          ? model.coldBackupCommits.slice(0, 25).map((rc) => {
              const diffKey = `bk:${rc.sha}`;
              const isExpanded = model.expandedCommitId === diffKey;
              const isLoadingDiff = isExpanded && model.coldBackupLoadingDiffSha === rc.sha;
              // Depend on coldBackupDiffRev so cached diffs appear immediately when prefetched
              const diffData = model.coldBackupDiffRev >= 0 ? getCachedBackupDiffSync(rc.sha) : null;
              return h.div.key(diffKey).class("history-item").children(
                h.div.class("history-item-head").children(
                  h.button
                    .class("history-item-main")
                    .attr("type", "button")
                    .attr("aria-expanded", isExpanded ? "true" : "false")
                    .on("click", Msg.ToggleBackupCommitDiff({ sha: rc.sha, parentSha: rc.parentSha }))
                    .children(
                      h.div.class("history-msg").children(rc.message),
                      h.div.class("history-meta").children(
                        `${formatCommitTime(rc.timestampSec)} · ${rc.shortSha}${
                          diffData ? ` · +${diffData.added} / −${diffData.removed}` : ""
                        }`,
                      ),
                    ),
                  h.div.class("history-item-actions").children(
                    h.button
                      .class("ico-pill", isExpanded && "is-active")
                      .attr("type", "button")
                      .attr("aria-label", isExpanded ? "Hide diff" : "Show diff")
                      .attr("title", isExpanded ? "Hide diff" : `Show diff for ${rc.shortSha}`)
                      .on("click", Msg.ToggleBackupCommitDiff({ sha: rc.sha, parentSha: rc.parentSha }))
                      .children(icon(h, I.diff, 14)),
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
                        h.div.class("leaf-diff-empty").children("Loading diff…"),
                      )
                    : renderLeafDiffBox(
                        h,
                        tools,
                        diffData,
                        `bk:${rc.shortSha}:`,
                        "No text changes in this file.",
                      )
                  : null,
              );
            })
          : [
              h.div.key("bk:empty").class("leaf-diff-empty").children(
                model.coldBackupHistoryLoading
                  ? "Loading backup history…"
                  : "Changes are committed automatically in the background.",
              ),
            ]
        : [...model.commits].reverse().map((c, idx) => {
            const origIdx = model.commits.length - 1 - idx;
            const prevCommit = origIdx > 0 ? model.commits[origIdx - 1] : null;
            const lineCount = countNonEmptyLinesCached(c.source);
            const isExpanded = model.expandedCommitId === c.id;
            const diffData =
              isExpanded && tools
                ? tools.summarizeSemanticLeafDiffHunks(prevCommit?.source ?? "", c.source)
                : null;
            return h.div.key(c.id).class("history-item").children(
              h.div.class("history-item-head").children(
                h.button
                  .class("history-item-main")
                  .attr("type", "button")
                  .attr("aria-expanded", isExpanded ? "true" : "false")
                  .on("click", Msg.ToggleCommitDiff({ id: c.id }))
                  .children(
                    h.div.class("history-msg").children(c.message),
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
                    .attr("title", isExpanded ? "Hide diff" : "Show diff")
                    .on("click", Msg.ToggleCommitDiff({ id: c.id }))
                    .children(icon(h, I.diff, 14)),
                ),
              ),
              isExpanded && diffData
                ? renderLeafDiffBox(
                    h,
                    tools,
                    diffData,
                    `c:${c.id}:`,
                    "No text changes from previous entry.",
                  )
                : null,
            );
          })),
    ),
  );
}
