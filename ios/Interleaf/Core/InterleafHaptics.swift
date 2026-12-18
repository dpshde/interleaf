import UIKit

/// Centralized, pre-warmed Taptic Engine haptics calibrated for Interleaf's
/// tactile paper-and-ink feel across every interaction surface.
@MainActor
enum InterleafHaptics {
    private static let softGen = UIImpactFeedbackGenerator(style: .soft)
    private static let lightGen = UIImpactFeedbackGenerator(style: .light)
    private static let mediumGen = UIImpactFeedbackGenerator(style: .medium)
    private static let rigidGen = UIImpactFeedbackGenerator(style: .rigid)
    private static let selectionGen = UISelectionFeedbackGenerator()
    private static let notificationGen = UINotificationFeedbackGenerator()

    /// Warm generators on app launch so the first interaction has zero latency.
    static func warmUp() {
        lightGen.prepare()
        selectionGen.prepare()
    }

    /// Gentle paper-soft feedback (dismissing popovers/sheets, back arrows, tag pills, subtle transitions).
    static func soft(intensity: CGFloat = 0.75) {
        softGen.impactOccurred(intensity: intensity)
        softGen.prepare()
    }

    /// Crisp selection tick (segmented controls, tabs, range steppers, book/chapter picker, filter rows).
    static func select() {
        selectionGen.selectionChanged()
        selectionGen.prepare()
    }

    /// Light tactile tap (tapping a verse, opening popovers/dock buttons, note cards, cross-references).
    static func tap() {
        lightGen.impactOccurred()
        lightGen.prepare()
    }

    /// Grounded medium thud (highlighting a passage, toggling Reader/Raw, adding notes/xrefs, opening Omnibox).
    static func medium() {
        mediumGen.impactOccurred()
        mediumGen.prepare()
    }

    /// Crisp mechanical detent (pinning a Strong's/phrase rule, applying a slash command).
    static func detent() {
        rigidGen.impactOccurred(intensity: 0.8)
        rigidGen.prepare()
    }

    /// Celebratory double-tap confirmation (Mark read, Verify AI, Save/Restore snapshot, Import, Format, Diagnostic fix, Copy).
    static func success() {
        notificationGen.notificationOccurred(.success)
        notificationGen.prepare()
    }

    /// Tactile caution beat (Delete note/xref/mark/layer, Clear highlights, Start blank, Import error).
    static func warning() {
        notificationGen.notificationOccurred(.warning)
        notificationGen.prepare()
    }
}
