import SwiftUI

/// Multi-leaf switcher: switch between connected remote leaf and local `.leaf` files,
/// duplicate any leaf (including read-only remote leaves) into a writable local copy,
/// create new local leaves, rename, or delete local leaves.
struct LeavesSheet: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    @Environment(\.dismiss) private var dismiss

    @State private var renamingEntry: LeafEntry?
    @State private var renameDraft: String = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(store.leaves) { entry in
                        leafRow(entry)
                    }
                } header: {
                    Text("Leaves")
                        .font(RawFonts.mono(11))
                        .foregroundStyle(palette.inkFaint)
                }

                Section {
                    Button {
                        store.duplicateActiveLeaf()
                        dismiss()
                    } label: {
                        Label("Duplicate Current Leaf", systemImage: "plus.square.on.square")
                            .font(RawFonts.ui(14, weight: .semibold))
                            .foregroundStyle(palette.accent)
                    }

                    Button {
                        store.createLocalLeaf()
                        dismiss()
                    } label: {
                        Label("New Local Leaf", systemImage: "plus")
                            .font(RawFonts.ui(14, weight: .medium))
                            .foregroundStyle(palette.ink)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle("Leaves")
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
            .alert("Rename Leaf", isPresented: Binding(
                get: { renamingEntry != nil },
                set: { if !$0 { renamingEntry = nil } }
            )) {
                TextField("Leaf name", text: $renameDraft)
                Button("Cancel", role: .cancel) { renamingEntry = nil }
                Button("Save") {
                    if let target = renamingEntry {
                        store.renameLeaf(target.id, to: renameDraft)
                    }
                    renamingEntry = nil
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private func leafRow(_ entry: LeafEntry) -> some View {
        let isActive = entry.id == store.activeLeafID
        Button {
            store.selectLeaf(entry.id)
            dismiss()
        } label: {
            HStack(spacing: 10) {
                Image(systemName: entry.isReadOnly ? "lock.fill" : (entry.isRemote ? "icloud" : "leaf"))
                    .font(.system(size: 14))
                    .foregroundStyle(entry.isReadOnly ? palette.guide : (isActive ? palette.accent : palette.inkSoft))
                    .frame(width: 22)

                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name)
                        .font(RawFonts.ui(14.5, weight: isActive ? .semibold : .regular))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                    Text(subtitle(for: entry))
                        .font(RawFonts.mono(11))
                        .foregroundStyle(entry.isReadOnly ? palette.guide : palette.inkFaint)
                }

                Spacer()

                if isActive {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.accent)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.kind == .local && store.leaves.count > 1 {
                Button(role: .destructive) {
                    store.deleteLocalLeaf(entry.id)
                } label: {
                    Label("Delete", systemImage: "trash")
                }
            }
            if entry.kind == .local {
                Button {
                    renameDraft = entry.name
                    renamingEntry = entry
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
                .tint(.gray)
            }
            Button {
                store.selectLeaf(entry.id)
                store.duplicateActiveLeaf()
                dismiss()
            } label: {
                Label("Duplicate", systemImage: "plus.square.on.square")
            }
            .tint(palette.accent)
        }
    }

    private func subtitle(for entry: LeafEntry) -> String {
        if entry.isRemote {
            let rev = RawStore.parseETagRev(entry.etag).map { "r\($0) " } ?? ""
            return entry.isReadOnly ? "\(rev)Remote read-only" : "\(rev)Remote read & write"
        }
        return "Local editable"
    }
}
