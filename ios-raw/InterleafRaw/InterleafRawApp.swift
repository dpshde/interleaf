import SwiftUI

@main
struct InterleafRawApp: App {
    @State private var store = RawStore()

    var body: some Scene {
        WindowGroup {
            RawRootView(store: store)
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Format .leaf") { store.formatDocument() }
                    .keyboardShortcut("f", modifiers: [.command, .shift])
                if store.isGitHubEnabled {
                    Button("GitHub History…") {
                        store.githubSheetPresented = true
                    }
                    .keyboardShortcut("h", modifiers: [.command, .shift])
                    if !store.remoteLeafIsReadOnly {
                        Button("Push Commit to GitHub") {
                            Task { await store.pushGitHubCommit() }
                        }
                        .keyboardShortcut("s", modifiers: [.command])
                    }
                }
            }
            CommandMenu("View") {
                Button("Cycle Reader / Split / Raw") { store.cycleViewMode() }
                    .keyboardShortcut("\\", modifiers: [.command])
                Button("Reset 50/50 Split") { store.splitRatio = DuoSplitLayout.defaultRatio }
                    .keyboardShortcut("0", modifiers: [.command])
                Button("Swap Split Sides") { store.rawLeading.toggle() }
                    .keyboardShortcut("\\", modifiers: [.command, .shift])
                Divider()
                Button("Toggle AST Inspector") { store.showAST.toggle() }
                    .keyboardShortcut("j", modifiers: [.command, .shift])
                Button("Toggle Paper / Ink") {
                    store.theme = (store.theme == .paper) ? .ink : .paper
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])
                Divider()
                Button("Previous Chapter") { store.stepChapter(-1) }
                    .keyboardShortcut("[", modifiers: [])
                Button("Next Chapter") { store.stepChapter(1) }
                    .keyboardShortcut("]", modifiers: [])
            }
        }
    }
}
