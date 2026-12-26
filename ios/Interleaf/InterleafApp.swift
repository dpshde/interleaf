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

/// Native macOS Menu Bar, iPadOS Multi-Window `@FocusedValue`, & Hold-⌘ Keyboard Discoverability commands.
/// Routes every shortcut natively to the focused window while falling back to `InterleafCommandHub.shared`
/// across Reader, Raw `.leaf`, Duo split view, and presented UIKit sheets.
private struct InterleafAppCommands: Commands {
    @FocusedValue(\.interleafCommandHub) private var focusedHub

    private var activeHub: InterleafCommandHub {
        focusedHub ?? InterleafCommandHub.shared
    }

    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button("Display Settings…") {
                activeHub.onOpenPanel?(.display)
            }
            .keyboardShortcut(",", modifiers: .command)
        }

        CommandMenu("Navigate") {
            Button("Search & Query…") {
                activeHub.onToggleOmnibox?()
            }
            .keyboardShortcut("k", modifiers: .command)

            Button("Go to Passage…") {
                activeHub.onOpenPanel?(.chapter)
            }
            .keyboardShortcut("g", modifiers: .command)

            Button("Spaces & Library…") {
                activeHub.onOpenPanel?(.spaces)
            }
            .keyboardShortcut("l", modifiers: .command)

            Divider()

            Button("Back") {
                activeHub.onNavigateHistory?(-1)
            }
            .keyboardShortcut("[", modifiers: .command)

            Button("Forward") {
                activeHub.onNavigateHistory?(1)
            }
            .keyboardShortcut("]", modifiers: .command)

            Divider()

            Button("Previous Chapter") {
                activeHub.onStepChapter?(-1)
            }
            .keyboardShortcut(.leftArrow, modifiers: .option)

            Button("Next Chapter") {
                activeHub.onStepChapter?(1)
            }
            .keyboardShortcut(.rightArrow, modifiers: .option)
        }

        CommandMenu("View") {
            Button("Toggle Reader / Raw .leaf") {
                activeHub.onToggleRaw?(false)
            }
            .keyboardShortcut("e", modifiers: .command)

            Button("Raw .leaf (Full File)") {
                activeHub.onToggleRaw?(true)
            }
            .keyboardShortcut("e", modifiers: [.command, .shift])

            Button("Toggle Duo View") {
                activeHub.onToggleDuo?()
            }
            .keyboardShortcut("\\", modifiers: .command)

            Button("Flip Duo Side (Left / Right)") {
                activeHub.onFlipDuoSide?()
            }
            .keyboardShortcut("\\", modifiers: [.command, .option])

            Divider()

            Button("Focus Reader") {
                activeHub.onFocusReader?()
            }
            .keyboardShortcut("1", modifiers: .command)

            Button("Focus Raw .leaf") {
                activeHub.onFocusRaw?()
            }
            .keyboardShortcut("2", modifiers: .command)

            Button("Find…") {
                activeHub.onTriggerFind?()
            }
            .keyboardShortcut("f", modifiers: .command)

            Divider()

            Button("Toggle Paper / Ink Theme") {
                guard let store = activeHub.store else { return }
                InterleafHaptics.select()
                store.theme = store.theme == .paper ? .ink : .paper
            }
            .keyboardShortcut("d", modifiers: [.command, .shift])

            Button("Switch Translation (BSB / KJV)") {
                guard let store = activeHub.store else { return }
                InterleafHaptics.select()
                store.translation = store.translation == .bsb ? .kjv : .bsb
            }
            .keyboardShortcut("t", modifiers: [.command, .option])

            Button("Toggle Prose / Verse-by-Verse") {
                guard let store = activeHub.store else { return }
                InterleafHaptics.select()
                store.layout = store.layout == .paragraph ? .vbv : .paragraph
            }
            .keyboardShortcut("v", modifiers: [.command, .option])
        }

        CommandMenu("Study") {
            Button("Study Controls…") {
                activeHub.onOpenPanel?(.controls)
            }
            .keyboardShortcut("j", modifiers: .command)

            Button("Mark Chapter Read Today") {
                guard let store = activeHub.store else { return }
                store.markReadToday(ref: store.currentChapter)
            }
            .keyboardShortcut("m", modifiers: [.command, .shift])

            Button("Format .leaf Document") {
                activeHub.onFormatDocument?()
            }
            .keyboardShortcut("f", modifiers: [.option, .shift])

            Divider()

            Button("Docs & Keyboard Shortcuts") {
                activeHub.onOpenPanel?(.docs)
            }
            .keyboardShortcut("/", modifiers: .command)
        }
    }
}
