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
/// Follows Apple's iOS 27.1 iPhone Duo HIG:
/// - Drives split eligibility from horizontal size class (`.regular`) or wide inner canvas, never device idiom.
/// - Preserves armed `.split` state seamlessly across fold/unfold transitions.
/// - When a physical `.division` hinge region is reported by iOS 27.1 (`ReservedRegion.Kind.division`),
///   aligns the Reader/RAW boundary directly across the fold with zero text or chrome crossing the crease.
enum DuoSplitLayout {
    static let minSplitWidth: CGFloat = 560
    static let minPaneWidth: CGFloat = 250
    static let dividerWidth: CGFloat = 1
    static let defaultRatio: Double = 0.50
    static let minRatio: Double = 0.28
    static let maxRatio: Double = 0.72
    static let centerSnapTolerance: Double = 0.015

    struct DivisionZone: Equatable, Sendable {
        let frame: CGRect
        let isActive: Bool
    }

    struct Resolved: Equatable, Sendable {
        let canSplit: Bool
        let isSplitActive: Bool
        let showsReader: Bool
        let showsRaw: Bool
        let readerFrame: CGRect
        let rawFrame: CGRect
        let dividerFrame: CGRect?
        let clampedReaderRatio: Double

        var dividerX: CGFloat? { dividerFrame?.minX }
    }

    static func supportsSplit(width: CGFloat, isRegularHorizontal: Bool = false) -> Bool {
        if isRegularHorizontal && width >= minPaneWidth * 2 + dividerWidth {
            return true
        }
        return width >= minSplitWidth
    }

    static func clampRatio(_ ratio: Double, containerWidth: CGFloat, seamWidth: CGFloat = dividerWidth) -> Double {
        guard containerWidth > seamWidth else { return defaultRatio }
        let usable = Double(containerWidth - seamWidth)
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
        size: CGSize,
        isRegularHorizontal: Bool = false,
        division: DivisionZone? = nil
    ) -> Resolved {
        let w = max(0, size.width)
        let h = max(0, size.height)
        let full = CGRect(x: 0, y: 0, width: w, height: h)
        let canSplit = supportsSplit(width: w, isRegularHorizontal: isRegularHorizontal)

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
                dividerFrame: nil,
                clampedReaderRatio: clampRatio(readerRatio, containerWidth: max(w, minSplitWidth))
            )
        }

        // If iOS 27.1 reports a vertical physical fold division (e.g., iPhone Duo inner hinge)
        // and the user is at the centered spread (or actively hinged), align panes cleanly on
        // opposite sides of the physical fold so zero glyphs or buttons cross the crease.
        let verticalDivision: DivisionZone? = {
            guard let d = division,
                  d.frame.height >= h * 0.5,
                  d.frame.midX >= minPaneWidth,
                  (w - d.frame.midX) >= minPaneWidth
            else { return nil }
            return d
        }()

        let snapToPhysicalFold = verticalDivision != nil && (
            verticalDivision!.isActive || abs(readerRatio - defaultRatio) <= centerSnapTolerance
        )

        if snapToPhysicalFold, let fold = verticalDivision {
            let seamW = max(dividerWidth, fold.isActive ? fold.frame.width : dividerWidth)
            let seamX = max(minPaneWidth, min(w - minPaneWidth - seamW, (fold.frame.midX - seamW / 2).rounded()))
            let rightX = seamX + seamW
            let leftRect = CGRect(x: 0, y: 0, width: seamX, height: h)
            let rightRect = CGRect(x: rightX, y: 0, width: max(0, w - rightX), height: h)
            let seamRect = CGRect(x: seamX, y: 0, width: seamW, height: h)
            let effectiveRatio = Double(rawLeading ? rightRect.width : leftRect.width) / Double(max(1, w - seamW))
            return Resolved(
                canSplit: true,
                isSplitActive: true,
                showsReader: true,
                showsRaw: true,
                readerFrame: rawLeading ? rightRect : leftRect,
                rawFrame: rawLeading ? leftRect : rightRect,
                dividerFrame: seamRect,
                clampedReaderRatio: effectiveRatio
            )
        }

        let clamped = clampRatio(readerRatio, containerWidth: w)
        let leftFrac = rawLeading ? (1.0 - clamped) : clamped
        let usable = max(0, w - dividerWidth)
        let leftW = (usable * leftFrac).rounded()
        let rightW = max(0, usable - leftW)
        let leftRect = CGRect(x: 0, y: 0, width: leftW, height: h)
        let rightRect = CGRect(x: leftW + dividerWidth, y: 0, width: rightW, height: h)
        let seamRect = CGRect(x: leftW, y: 0, width: dividerWidth, height: h)
        return Resolved(
            canSplit: true,
            isSplitActive: true,
            showsReader: true,
            showsRaw: true,
            readerFrame: rawLeading ? rightRect : leftRect,
            rawFrame: rawLeading ? leftRect : rightRect,
            dividerFrame: seamRect,
            clampedReaderRatio: clamped
        )
    }
}
