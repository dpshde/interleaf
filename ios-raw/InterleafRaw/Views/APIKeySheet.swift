import SwiftUI

/// Simple Interleaf `/v1/leaf` API Key configuration & Pull/Push sync sheet.
/// Enforces read-only scopes cleanly: hides Push on read-only keys and offers 1-tap Duplicate to a local leaf.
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
        VStack(spacing: 0) {
            HStack {
                Text("Interleaf API")
                    .font(RawFonts.ui(15, weight: .semibold))
                    .foregroundStyle(palette.ink)
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }
            .padding(.horizontal, 16)
            .frame(height: 46)

            Rectangle().fill(palette.border).frame(height: 1)

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    statusRow

                    VStack(alignment: .leading, spacing: 6) {
                        Text("API key")
                            .font(RawFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(palette.inkSoft)
                        SecureField("ilf_...", text: $apiKeyInput)
                            .font(RawFonts.mono(13.5))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled(true)
                            .padding(.horizontal, 10)
                            .frame(height: 40)
                            .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.borderStrong, lineWidth: 1))
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Server")
                            .font(RawFonts.ui(12.5, weight: .semibold))
                            .foregroundStyle(palette.inkSoft)
                        TextField(LeafAPIClient.defaultOrigin, text: $originInput)
                            .font(RawFonts.mono(13))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled(true)
                            .keyboardType(.URL)
                            .padding(.horizontal, 10)
                            .frame(height: 40)
                            .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.border, lineWidth: 1))
                    }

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
                                ProgressView().tint(palette.onAccent).scaleEffect(0.8)
                            }
                            Text(store.hasAPIKey ? "Update & Pull" : "Connect & Pull")
                                .font(RawFonts.ui(14, weight: .semibold))
                        }
                        .foregroundStyle(palette.onAccent)
                        .frame(maxWidth: .infinity)
                        .frame(height: 42)
                        .background(palette.accent, in: RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                    .disabled(apiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.syncStatus.isBusy)

                    if store.hasAPIKey {
                        HStack(spacing: 8) {
                            Button {
                                Task { await store.pullFromInterleaf(silent: false, activateRemote: true) }
                            } label: {
                                Label("Pull", systemImage: "arrow.down")
                                    .font(RawFonts.ui(13, weight: .semibold))
                                    .foregroundStyle(palette.ink)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 36)
                                    .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)

                            if remoteIsReadOnly {
                                Button {
                                    if let r = remoteEntry { store.selectLeaf(r.id) }
                                    store.duplicateActiveLeaf()
                                    dismiss()
                                } label: {
                                    Label("Duplicate Local", systemImage: "doc.on.doc")
                                        .font(RawFonts.ui(13, weight: .semibold))
                                        .foregroundStyle(palette.accent)
                                        .frame(maxWidth: .infinity)
                                        .frame(height: 36)
                                        .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.accent, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            } else {
                                Button {
                                    Task { await store.pushToInterleaf(allowShrink: false) }
                                } label: {
                                    Label("Push", systemImage: "arrow.up")
                                        .font(RawFonts.ui(13, weight: .semibold))
                                        .foregroundStyle(palette.ink)
                                        .frame(maxWidth: .infinity)
                                        .frame(height: 36)
                                        .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(palette.border, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        if case .confirmShrink(let msg) = store.syncStatus {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(msg)
                                    .font(RawFonts.ui(12.5))
                                    .foregroundStyle(palette.accentInk)
                                Button {
                                    Task { await store.pushToInterleaf(allowShrink: true) }
                                } label: {
                                    Text("Confirm large delete")
                                        .font(RawFonts.ui(13, weight: .semibold))
                                        .foregroundStyle(palette.onAccent)
                                        .frame(maxWidth: .infinity)
                                        .frame(height: 36)
                                        .background(palette.accent, in: RoundedRectangle(cornerRadius: 4))
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(10)
                            .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: 4))
                        }

                        Button(role: .destructive) {
                            store.disconnectAPIKey()
                            apiKeyInput = ""
                        } label: {
                            Text("Disconnect key")
                                .font(RawFonts.ui(13, weight: .semibold))
                                .foregroundStyle(palette.accentInk)
                                .frame(maxWidth: .infinity)
                                .frame(height: 36)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(16)
            }
        }
        .background(palette.bg)
        .onAppear {
            apiKeyInput = LeafKeychain.load() ?? ""
            originInput = store.apiOrigin
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private var statusRow: some View {
        let (label, color): (String, Color) = {
            switch store.syncStatus {
            case .local: return ("Local leaf", palette.inkSoft)
            case .syncing: return ("Syncing with /v1/leaf…", palette.guide)
            case .synced(let rev): return (rev.map { "Connected (Read & Write, rev \($0))" } ?? "Connected (Read & Write)", palette.ok)
            case .readOnly(let rev): return (rev.map { "Connected (Read-only, rev \($0)) — duplicate to edit" } ?? "Connected (Read-only) — duplicate to edit", palette.guide)
            case .dirty: return ("Local edits pending push", palette.guide)
            case .confirmShrink: return ("Large deletion awaits confirmation", palette.accentInk)
            case .error(let msg): return (msg, palette.accentInk)
            }
        }()
        Text(label)
            .font(RawFonts.mono(12))
            .foregroundStyle(color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(palette.subtle, in: RoundedRectangle(cornerRadius: 4))
    }
}
