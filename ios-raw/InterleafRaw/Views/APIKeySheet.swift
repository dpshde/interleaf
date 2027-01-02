import SwiftUI

/// Native Interleaf `/v1/leaf` API Key configuration sheet.
/// Syncs automatically on connect and edit — manual Push / Commit Restore only appear when
/// GitHub backup is enabled on the account.
struct APIKeySheet: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    @Environment(\.dismiss) private var dismiss

    @State private var apiKeyInput: String = ""
    @State private var originInput: String = ""

    private var remoteEntry: LeafEntry? {
        store.leaves.first(where: { $0.id == LeafLibrary.remoteLeafID })
    }

    private var remoteIsReadOnly: Bool {
        remoteEntry?.isReadOnly == true
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    statusRow
                }

                Section("Credentials") {
                    SecureField("API key (ilf_...)", text: $apiKeyInput)
                        .font(RawFonts.mono(13.5))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)

                    TextField(LeafAPIClient.defaultOrigin, text: $originInput)
                        .font(RawFonts.mono(13))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .keyboardType(.URL)

                    Button {
                        Task {
                            await store.connectAPIKey(apiKeyInput, origin: originInput)
                            switch store.syncStatus {
                            case .synced, .readOnly:
                                RawHaptics.light()
                                dismiss()
                            default:
                                break
                            }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            if store.syncStatus.isBusy {
                                ProgressView().controlSize(.small)
                            }
                            Text(store.hasAPIKey ? "Update Key" : "Connect")
                                .font(RawFonts.ui(14, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(palette.accent)
                    .disabled(apiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.syncStatus.isBusy)
                }

                if store.hasAPIKey && remoteIsReadOnly {
                    Section {
                        Button {
                            if let r = remoteEntry { store.selectLeaf(r.id) }
                            store.duplicateActiveLeaf()
                            dismiss()
                        } label: {
                            Label("Duplicate to Editable Local Copy", systemImage: "plus.square.on.square")
                                .foregroundStyle(palette.accent)
                        }
                    }
                }

                if store.isGitHubEnabled {
                    Section("GitHub Backup") {
                        Button {
                            dismiss()
                            store.githubSheetPresented = true
                        } label: {
                            HStack {
                                Label(store.githubBackup?.repoDisplay ?? "Commits & Push", systemImage: "clock.arrow.circlepath")
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption)
                                    .foregroundStyle(palette.inkFaint)
                            }
                        }
                    }
                }

                if case .confirmShrink(let msg) = store.syncStatus {
                    Section("Large Deletion") {
                        Text(msg)
                            .font(RawFonts.ui(12.5))
                            .foregroundStyle(palette.accentInk)
                        Button("Confirm Large Delete", role: .destructive) {
                            Task { await store.pushToInterleaf(allowShrink: true) }
                        }
                    }
                }

                if store.hasAPIKey {
                    Section {
                        Button("Disconnect Key", role: .destructive) {
                            store.disconnectAPIKey()
                            apiKeyInput = ""
                        }
                    }
                }
            }
            .navigationTitle("Interleaf API")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close")
                }
            }
        }
        .onAppear {
            apiKeyInput = LeafKeychain.load() ?? ""
            originInput = store.apiOrigin
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private var statusRow: some View {
        let (label, icon, color): (String, String, Color) = {
            switch store.syncStatus {
            case .local: return ("Local leaf", "leaf", palette.inkSoft)
            case .syncing: return ("Syncing…", "arrow.triangle.2.circlepath", palette.guide)
            case .synced(let rev): return (rev.map { "Connected (Read & Write, r\($0))" } ?? "Connected (Read & Write)", "checkmark.icloud", palette.ok)
            case .readOnly(let rev): return (rev.map { "Connected (Read-only, r\($0))" } ?? "Connected (Read-only)", "lock.icloud", palette.guide)
            case .dirty: return ("Syncing edits…", "icloud.and.arrow.up", palette.guide)
            case .confirmShrink: return ("Large deletion awaits confirmation", "exclamationmark.icloud", palette.accentInk)
            case .error(let msg): return (msg, "exclamationmark.icloud", palette.accentInk)
            }
        }()
        Label(label, systemImage: icon)
            .font(RawFonts.mono(12))
            .foregroundStyle(color)
    }
}
