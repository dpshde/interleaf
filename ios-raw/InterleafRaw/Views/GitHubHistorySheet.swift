import SwiftUI

/// Native GitHub backup commit history, restore-from-any-commit, and push-new-commit sheet.
/// Only reachable when the connected Interleaf account has GitHub backup enabled (`/api/me/backup/github`).
struct GitHubHistorySheet: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    @Environment(\.dismiss) private var dismiss

    @State private var commitMessage: String = ""
    @State private var pendingRestore: GitHubCommit?

    private var repoSummary: String {
        guard let gh = store.githubBackup else { return "GitHub" }
        return "\(gh.branch) · \(gh.path)"
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.githubBackup?.repoDisplay ?? "GitHub")
                            .font(RawFonts.ui(15, weight: .semibold))
                            .foregroundStyle(palette.ink)
                        Text(repoSummary)
                            .font(RawFonts.mono(11.5))
                            .foregroundStyle(palette.inkSoft)
                        if let gh = store.githubBackup {
                            HStack(spacing: 6) {
                                Image(systemName: gh.dirty ? "circle.fill" : "checkmark.circle.fill")
                                    .font(.system(size: 10))
                                    .foregroundStyle(gh.dirty ? palette.guide : palette.ok)
                                Text(gh.dirty ? "Uncommitted edits pending push" : "Up to date with GitHub")
                                    .font(RawFonts.mono(11))
                                    .foregroundStyle(gh.dirty ? palette.guide : palette.ok)
                            }
                            .padding(.top, 2)
                        }
                    }
                    .padding(.vertical, 2)
                }

                if !store.remoteLeafIsReadOnly {
                    Section("Push New Commit") {
                        TextField("Commit message (optional)", text: $commitMessage)
                            .font(RawFonts.mono(13))
                            .textInputAutocapitalization(.sentences)

                        Button {
                            let msg = commitMessage
                            Task {
                                await store.pushGitHubCommit(message: msg)
                                if store.githubError == nil {
                                    commitMessage = ""
                                }
                            }
                        } label: {
                            HStack(spacing: 8) {
                                if store.githubBusy {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Image(systemName: "arrow.up.circle.fill")
                                }
                                Text("Push Commit")
                                    .font(RawFonts.ui(14, weight: .semibold))
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(palette.accent)
                        .disabled(store.githubBusy)
                    }
                }

                if let err = store.githubError, !err.isEmpty {
                    Section {
                        Text(err)
                            .font(RawFonts.mono(12))
                            .foregroundStyle(palette.accentInk)
                    }
                }

                Section {
                    if store.githubBusy && store.githubCommits.isEmpty {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("Loading commits…")
                                .font(RawFonts.ui(13.5))
                                .foregroundStyle(palette.inkSoft)
                        }
                    } else if store.githubCommits.isEmpty {
                        Text("No GitHub commits yet.")
                            .font(RawFonts.ui(13.5))
                            .foregroundStyle(palette.inkSoft)
                    } else {
                        ForEach(store.githubCommits) { commit in
                            Button {
                                pendingRestore = commit
                            } label: {
                                commitRow(commit)
                            }
                            .buttonStyle(.plain)
                            .disabled(store.githubBusy)
                        }
                    }
                } header: {
                    HStack {
                        Text("Commits")
                        Spacer()
                        Text("Tap to restore")
                            .font(.caption2)
                            .textCase(nil)
                            .foregroundStyle(palette.inkFaint)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("GitHub")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        Task { await store.loadGitHubHistory() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(store.githubBusy)
                    .accessibilityLabel("Refresh commits")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close")
                }
            }
            .alert(
                pendingRestore.map { "Restore \($0.shortSha)?" } ?? "Restore Commit?",
                isPresented: Binding(
                    get: { pendingRestore != nil },
                    set: { if !$0 { pendingRestore = nil } }
                ),
                presenting: pendingRestore
            ) { commit in
                Button("Cancel", role: .cancel) { pendingRestore = nil }
                Button(store.remoteLeafIsReadOnly ? "Restore as Local Copy" : "Restore") {
                    pendingRestore = nil
                    Task {
                        await store.restoreGitHubCommit(commit)
                        if store.githubError == nil {
                            dismiss()
                        }
                    }
                }
            } message: { commit in
                if store.remoteLeafIsReadOnly {
                    Text("\"\(commit.message)\"\n\nCreates an editable local copy from commit \(commit.shortSha).")
                } else {
                    Text("\"\(commit.message)\"\n\nReplaces your active Interleaf study with commit \(commit.shortSha). You can push a new commit afterward.")
                }
            }
            .task {
                if store.githubCommits.isEmpty {
                    await store.loadGitHubHistory()
                }
            }
        }
        .presentationDetents([.large])
    }

    private func commitRow(_ commit: GitHubCommit) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(commit.shortSha)
                    .font(RawFonts.mono(11.5, bold: true))
                    .foregroundStyle(palette.accent)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: 4))

                Text(commit.message)
                    .font(RawFonts.ui(14, weight: .medium))
                    .foregroundStyle(palette.ink)
                    .lineLimit(2)

                Spacer(minLength: 4)

                Image(systemName: "arrow.uturn.backward")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(palette.inkFaint)
            }

            HStack(spacing: 6) {
                Text(commit.author)
                Text("·")
                Text(commit.date, style: .relative)
            }
            .font(RawFonts.mono(11))
            .foregroundStyle(palette.inkFaint)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}
