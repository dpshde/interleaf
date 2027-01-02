import CoreGraphics
import Foundation

enum RawViewMode: String, CaseIterable, Codable, Sendable {
    case reader
    case split
    case raw
}

enum CompactPane: String, Codable, Sendable {
    case reader
    case raw
}

/// Pure, testable fold/unfold split geometry resolver for Apple iPhone Duo, iPad, Mac, and iPhone.
/// Folded/compact screens (`< 600pt`) seamlessly collapse to single-pane Reader or RAW while
/// keeping armed `.split` state so unfolding an iPhone Duo opens 50/50 side-by-side automatically.
enum DuoSplitLayout {
    static let minSplitWidth: CGFloat = 600
    static let minPaneWidth: CGFloat = 260
    static let dividerWidth: CGFloat = 1
    static let defaultRatio: Double = 0.50
    static let minRatio: Double = 0.28
    static let maxRatio: Double = 0.72
    static let centerSnapTolerance: Double = 0.015

    struct Resolved: Equatable, Sendable {
        let canSplit: Bool
        let isSplitActive: Bool
        let showsReader: Bool
        let showsRaw: Bool
        let readerFrame: CGRect
        let rawFrame: CGRect
        let dividerX: CGFloat?
        let clampedReaderRatio: Double
    }

    static func supportsSplit(width: CGFloat) -> Bool {
        width >= minSplitWidth
    }

    static func clampRatio(_ ratio: Double, containerWidth: CGFloat) -> Double {
        guard containerWidth > dividerWidth else { return defaultRatio }
        let usable = Double(containerWidth - dividerWidth)
        let minFromWidth = Double(minPaneWidth) / usable
        let lo = min(0.5, max(minRatio, minFromWidth))
        let hi = max(0.5, min(maxRatio, 1.0 - minFromWidth))
        return min(hi, max(lo, ratio))
    }

    static func ratio(forDividerX x: CGFloat, rawLeading: Bool, containerWidth: CGFloat, snapToCenter: Bool = true) -> Double {
        let usable = max(1, containerWidth - dividerWidth)
        let leftFrac = Double(x) / Double(usable)
        let readerFrac = rawLeading ? (1.0 - leftFrac) : leftFrac
        let clamped = clampRatio(readerFrac, containerWidth: containerWidth)
        if snapToCenter && abs(clamped - defaultRatio) <= centerSnapTolerance {
            return defaultRatio
        }
        return clamped
    }

    static func resolve(
        mode: RawViewMode,
        compactPane: CompactPane,
        rawLeading: Bool,
        readerRatio: Double,
        size: CGSize
    ) -> Resolved {
        let w = max(0, size.width)
        let h = max(0, size.height)
        let full = CGRect(x: 0, y: 0, width: w, height: h)
        let canSplit = supportsSplit(width: w)

        guard mode == .split && canSplit else {
            let showRaw: Bool
            if mode == .raw {
                showRaw = true
            } else if mode == .reader {
                showRaw = false
            } else {
                showRaw = (compactPane == .raw)
            }
            return Resolved(
                canSplit: canSplit,
                isSplitActive: false,
                showsReader: !showRaw,
                showsRaw: showRaw,
                readerFrame: full,
                rawFrame: full,
                dividerX: nil,
                clampedReaderRatio: clampRatio(readerRatio, containerWidth: max(w, minSplitWidth))
            )
        }

        let clamped = clampRatio(readerRatio, containerWidth: w)
        let leftFrac = rawLeading ? (1.0 - clamped) : clamped
        let usable = max(0, w - dividerWidth)
        let leftW = (usable * leftFrac).rounded()
        let rightW = max(0, usable - leftW)
        let leftRect = CGRect(x: 0, y: 0, width: leftW, height: h)
        let rightRect = CGRect(x: leftW + dividerWidth, y: 0, width: rightW, height: h)
        return Resolved(
            canSplit: true,
            isSplitActive: true,
            showsReader: true,
            showsRaw: true,
            readerFrame: rawLeading ? rightRect : leftRect,
            rawFrame: rawLeading ? leftRect : rightRect,
            dividerX: leftW,
            clampedReaderRatio: clamped
        )
    }
}
