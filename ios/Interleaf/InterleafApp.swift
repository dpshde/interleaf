import SwiftUI

@main
struct InterleafApp: App {
    private static let isRunningTests =
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        || ProcessInfo.processInfo.environment["XCTestBundlePath"] != nil

    var body: some Scene {
        WindowGroup {
            if Self.isRunningTests {
                Color.clear
            } else {
                RootReaderView()
            }
        }
        .commands {
            if !Self.isRunningTests {
                InterleafAppCommands()
            }
        }
    }
}

/// Native macOS Menu Bar & iPadOS Hold-⌘ Keyboard Discoverability commands.
/// Uses `InterleafCommandHub.shared` so shortcuts remain responsive across Reader, Raw `.leaf`,
/// and presented UIKit sheets without ever altering iPhone touch UX.
private struct InterleafAppCommands: Commands {
    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button("Display Settings…") {
                InterleafCommandHub.shared.onOpenPanel?(.display)
            }
            .keyboardShortcut(",", modifiers: .command)
        }

        CommandMenu("Navigate") {
            Button("Search & Query…") {
                InterleafCommandHub.shared.onToggleOmnibox?()
            }
            .keyboardShortcut("k", modifiers: .command)

            Button("Go to Passage…") {
                InterleafCommandHub.shared.onOpenPanel?(.chapter)
            }
            .keyboardShortcut("g", modifiers: .command)

            Button("Spaces & Library…") {
                InterleafCommandHub.shared.onOpenPanel?(.spaces)
            }
            .keyboardShortcut("l", modifiers: .command)

            Divider()

            Button("Back") {
                InterleafCommandHub.shared.onNavigateHistory?(-1)
            }
            .keyboardShortcut("[", modifiers: .command)

            Button("Forward") {
                InterleafCommandHub.shared.onNavigateHistory?(1)
            }
            .keyboardShortcut("]", modifiers: .command)

            Divider()

            Button("Previous Chapter") {
                InterleafCommandHub.shared.onStepChapter?(-1)
            }
            .keyboardShortcut(.leftArrow, modifiers: .option)

            Button("Next Chapter") {
                InterleafCommandHub.shared.onStepChapter?(1)
            }
            .keyboardShortcut(.rightArrow, modifiers: .option)
        }

        CommandMenu("View") {
            Button("Toggle Reader / Raw .leaf") {
                InterleafCommandHub.shared.onToggleRaw?(false)
            }
            .keyboardShortcut("e", modifiers: .command)

            Button("Raw .leaf (Full File)") {
                InterleafCommandHub.shared.onToggleRaw?(true)
            }
            .keyboardShortcut("e", modifiers: [.command, .shift])

            Button("Toggle Duo View") {
                InterleafCommandHub.shared.onToggleDuo?()
            }
            .keyboardShortcut("\\", modifiers: .command)

            Button("Flip Duo Side (Left / Right)") {
                InterleafCommandHub.shared.onFlipDuoSide?()
            }
            .keyboardShortcut("\\", modifiers: [.command, .option])

            Button("Find…") {
                InterleafCommandHub.shared.onTriggerFind?()
            }
            .keyboardShortcut("f", modifiers: .command)

            Divider()

            Button("Toggle Paper / Ink Theme") {
                guard let store = InterleafCommandHub.shared.store else { return }
                InterleafHaptics.select()
                store.theme = store.theme == .paper ? .ink : .paper
            }
            .keyboardShortcut("d", modifiers: [.command, .shift])

            Button("Switch Translation (BSB / KJV)") {
                guard let store = InterleafCommandHub.shared.store else { return }
                InterleafHaptics.select()
                store.translation = store.translation == .bsb ? .kjv : .bsb
            }
            .keyboardShortcut("t", modifiers: [.command, .option])

            Button("Toggle Prose / Verse-by-Verse") {
                guard let store = InterleafCommandHub.shared.store else { return }
                InterleafHaptics.select()
                store.layout = store.layout == .paragraph ? .vbv : .paragraph
            }
            .keyboardShortcut("v", modifiers: [.command, .option])
        }

        CommandMenu("Study") {
            Button("Study Controls…") {
                InterleafCommandHub.shared.onOpenPanel?(.controls)
            }
            .keyboardShortcut("j", modifiers: .command)

            Button("Mark Chapter Read Today") {
                guard let store = InterleafCommandHub.shared.store else { return }
                store.markReadToday(ref: store.currentChapter)
            }
            .keyboardShortcut("m", modifiers: [.command, .shift])

            Button("Format .leaf Document") {
                InterleafCommandHub.shared.onFormatDocument?()
            }
            .keyboardShortcut("f", modifiers: [.option, .shift])

            Divider()

            Button("Docs & Keyboard Shortcuts") {
                InterleafCommandHub.shared.onOpenPanel?(.docs)
            }
            .keyboardShortcut("/", modifiers: .command)
        }
    }
}
