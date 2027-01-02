import SwiftUI

/// Compact Book -> Chapter picker sheet (bottom sheet on folded iPhone, form sheet on unfolded iPhone Duo / iPad).
struct BookChapterPickerSheet: View {
    @Bindable var store: RawStore
    let palette: RawPalette
    @Environment(\.dismiss) private var dismiss

    @State private var selectedBook: RawBookInfo?

    private var books: [RawBookInfo] { RawFFI.booksCatalog() }
    private var otBooks: [RawBookInfo] { books.filter { $0.testament == "OT" } }
    private var ntBooks: [RawBookInfo] { books.filter { $0.testament == "NT" } }

    private var currentBookCode: String {
        String(store.currentChapter.split(separator: ".").first ?? "ROM")
    }

    private var currentChapterNum: Int {
        Int(store.currentChapter.split(separator: ".").last ?? "8") ?? 8
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if let bk = selectedBook {
                    Button {
                        selectedBook = nil
                        RawHaptics.selection()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "chevron.left").font(.system(size: 12, weight: .semibold))
                            Text("Books")
                        }
                        .font(RawFonts.ui(13, weight: .semibold))
                        .foregroundStyle(palette.inkSoft)
                    }
                    .buttonStyle(.plain)

                    Text(bk.name)
                        .font(RawFonts.ui(15, weight: .semibold))
                        .foregroundStyle(palette.ink)
                } else {
                    Text("Jump to passage")
                        .font(RawFonts.ui(15, weight: .semibold))
                        .foregroundStyle(palette.ink)
                }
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
                if let bk = selectedBook {
                    let cols = Array(repeating: GridItem(.flexible(), spacing: 6), count: 6)
                    LazyVGrid(columns: cols, spacing: 6) {
                        ForEach(1...max(1, bk.chapters), id: \.self) { ch in
                            let isCur = bk.code == currentBookCode && ch == currentChapterNum
                            Button {
                                store.selectChapter("\(bk.code).\(ch)")
                                RawHaptics.selection()
                                dismiss()
                            } label: {
                                Text("\(ch)")
                                    .font(RawFonts.mono(13, bold: isCur))
                                    .foregroundStyle(isCur ? palette.onAccent : palette.ink)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 36)
                                    .background(isCur ? palette.accent : palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(16)
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        bookSection(title: "Old Testament", list: otBooks)
                        bookSection(title: "New Testament", list: ntBooks)
                    }
                    .padding(16)
                }
            }
        }
        .background(palette.bg)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func bookSection(title: String, list: [RawBookInfo]) -> some View {
        let cols = [GridItem(.adaptive(minimum: 112), spacing: 6)]
        return VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(RawFonts.ui(12, weight: .semibold))
                .foregroundStyle(palette.inkFaint)
            LazyVGrid(columns: cols, spacing: 6) {
                ForEach(list) { bk in
                    let isCur = bk.code == currentBookCode
                    Button {
                        if bk.chapters <= 1 {
                            store.selectChapter("\(bk.code).1")
                            RawHaptics.selection()
                            dismiss()
                        } else {
                            selectedBook = bk
                            RawHaptics.selection()
                        }
                    } label: {
                        Text(bk.name)
                            .font(RawFonts.ui(13, weight: isCur ? .semibold : .regular))
                            .foregroundStyle(isCur ? palette.onAccent : palette.ink)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(isCur ? palette.accent : palette.subtle, in: RoundedRectangle(cornerRadius: 4))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}
