import CoreText
import GameController
import SwiftUI
import UIKit

/// Single source of truth for iOS interaction motion budgets:
/// every animated tap/snap settles in <= 80ms (+ <= 16.7ms frame headroom at 60Hz => <= 100ms total).
enum InterleafMotion {
    static let pressDuration: TimeInterval = 0.06
    static let snapDuration: TimeInterval = 0.08
    static let press: Animation = .easeOut(duration: pressDuration)
    static let snap: Animation = .easeOut(duration: snapDuration)
    /// Smooth, velocity-preserving, interruptible spring for sliding the floating dock & reading veil
    /// without abrupt bezier restarts mid-scroll.
    static let dockSpring: Animation = .spring(response: 0.24, dampingFraction: 0.88)
}

/// Platform & regular-width layout classifier.
/// Keeps standard iPhones and folded iPhone Duo outer screens as compact bottom sheets,
/// while Apple Silicon Macs ("Designed for iPad"), regular-width iPads, and unfolded
/// iPhone Duo inner screens (`.regular` × `.regular`) get desktop-caliber floating form
/// sheets, close chrome, pointer hover, and keyboard ergonomics.
@MainActor
enum InterleafPlatform {
    static var isMac: Bool {
        ProcessInfo.processInfo.isiOSAppOnMac
    }

    static func isDesktopSheet(
        horizontalSizeClass: UserInterfaceSizeClass?,
        verticalSizeClass: UserInterfaceSizeClass? = nil,
        idiom: UIUserInterfaceIdiom = UIDevice.current.userInterfaceIdiom,
        isMac: Bool = ProcessInfo.processInfo.isiOSAppOnMac
    ) -> Bool {
        if isMac { return true }
        guard horizontalSizeClass == .regular else { return false }
        return idiom == .pad || verticalSizeClass == .regular
    }

    static func isDesktopSheet(
        uiHorizontalSizeClass: UIUserInterfaceSizeClass,
        uiVerticalSizeClass: UIUserInterfaceSizeClass = .unspecified,
        idiom: UIUserInterfaceIdiom = UIDevice.current.userInterfaceIdiom,
        isMac: Bool = ProcessInfo.processInfo.isiOSAppOnMac
    ) -> Bool {
        if isMac { return true }
        guard uiHorizontalSizeClass == .regular else { return false }
        return idiom == .pad || uiVerticalSizeClass == .regular
    }

    /// True on Apple Silicon Macs, iPads, or any iOS device with a paired hardware keyboard.
    /// Keeps touch-only iPhones completely untouched (never invokes `becomeFirstResponder` on non-text VCs).
    static func shouldClaimHardwareKeyFocus(
        idiom: UIUserInterfaceIdiom = UIDevice.current.userInterfaceIdiom,
        isMac: Bool = ProcessInfo.processInfo.isiOSAppOnMac
    ) -> Bool {
        isMac || idiom == .pad || GCKeyboard.coalesced != nil
    }
}

private struct InterleafDesktopSheetKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

extension EnvironmentValues {
    /// True when the sheet is presented as a centered Mac / regular-iPad `.formSheet`
    /// (independent of UIKit's narrow-modal `.compact` inner `horizontalSizeClass`).
    var interleafDesktopSheet: Bool {
        get { self[InterleafDesktopSheetKey.self] }
        set { self[InterleafDesktopSheetKey.self] = newValue }
    }
}

/// Lightweight main-actor command bridge wiring macOS Menu Bar `.commands` and iPadOS Hold-⌘ HUD
/// to the live `RootReaderView` / `ReaderStore` even while a UIKit modal sheet is presented.
@MainActor
final class InterleafCommandHub {
    static let shared = InterleafCommandHub()

    weak var store: ReaderStore?
    var onToggleOmnibox: (() -> Void)?
    var onOpenPanel: ((ActivePanel) -> Void)?
    var onToggleRaw: ((Bool) -> Void)?
    var onToggleSplit: (() -> Void)?
    var onFlipSplitSide: (() -> Void)?
    var onToggleSplitSync: (() -> Void)?
    var onTriggerFind: (() -> Void)?
    var onStepChapter: ((Int) -> Void)?
    var onNavigateHistory: ((Int) -> Void)?
    var onHandleEscape: (() -> Bool)?
    var onFormatDocument: (() -> Void)?

    // Optional Raw `.leaf` workspace hooks (installed only while `RawWorkspaceView` is mounted)
    var onRawOpenFind: ((Bool) -> Void)?
    var onRawCloseFind: (() -> Bool)?
    var onRawFormat: (() -> Void)?
}

enum ReaderTheme: String, CaseIterable, Codable, Sendable {
    case paper
    case ink

    var colorScheme: ColorScheme {
        self == .paper ? .light : .dark
    }

    var palette: ThemePalette {
        self == .paper ? .paper : .ink
    }
}

enum ReaderFontFamily: String, CaseIterable, Codable, Sendable {
    case serif
    case sans
}

enum ReaderLayout: String, CaseIterable, Codable, Sendable {
    case paragraph
    case vbv
}

enum MarginNotesMode: String, CaseIterable, Codable, Sendable {
    case markers
    case preview
}

enum BibleTranslation: String, CaseIterable, Codable, Sendable {
    case bsb = "BSB"
    case kjv = "KJV"
}

enum VersificationMode: String, CaseIterable, Codable, Sendable {
    case eng
    case org
}

struct ThemePalette: Sendable {
    // Core surfaces & hairlines (exact DESIGN.md & src/styles.css tokens)
    let bgHex: UInt32
    let subtleHex: UInt32
    let hoverHex: UInt32
    let inkHex: UInt32
    let inkSoftHex: UInt32
    let inkFaintHex: UInt32
    let accentHex: UInt32
    let accentInkHex: UInt32
    let aiHex: UInt32
    let okHex: UInt32
    let guideHex: UInt32

    let isDark: Bool

    var bg: Color { Color(hex: bgHex) }
    var subtle: Color { Color(hex: subtleHex) }
    var hover: Color { Color(hex: hoverHex) }

    /// Native iOS inset-grouped sheet ground (clean light paper in Paper, true obsidian black in Ink).
    var sheetBg: Color {
        isDark ? Color(hex: 0x0B0B0F) : Color(hex: 0xF4F4F2)
    }

    /// Elevated crisp white card in Paper, clean dark grey card in route.bible Dark mode.
    var cardBg: Color {
        isDark ? Color(hex: 0x17171D) : Color(hex: 0xFFFFFF)
    }

    /// Crisp hairline framing elevated cards.
    var cardBorder: Color {
        isDark
            ? Color(hex: 0xF1F3F7, alpha: 0.10)
            : Color(hex: 0x18181A, alpha: 0.085)
    }

    /// Soft physical paper-lift shadow for note & sheet cards.
    var cardShadow: Color {
        isDark
            ? Color.black.opacity(0.45)
            : Color(red: 24.0 / 255.0, green: 24.0 / 255.0, blue: 26.0 / 255.0).opacity(0.055)
    }

    /// High-contrast foreground on solid `accent` pills (white on Vermilion, deep ink on route.bible purple).
    var onAccent: Color {
        isDark ? Color(hex: 0x120F1B) : Color.white
    }

    var ink: Color { Color(hex: inkHex) }
    var inkSoft: Color { Color(hex: inkSoftHex) }
    var inkFaint: Color { Color(hex: inkFaintHex) }
    var accent: Color { Color(hex: accentHex) }
    var accentInk: Color { Color(hex: accentInkHex) }
    var ai: Color { Color(hex: aiHex) }
    var ok: Color { Color(hex: okHex) }
    var guide: Color { Color(hex: guideHex) }

    var border: Color {
        isDark
            ? Color(hex: 0xF1F3F7, alpha: 0.12)
            : Color(hex: 0x18181A, alpha: 0.12)
    }

    var borderStrong: Color {
        isDark
            ? Color(hex: 0xF1F3F7, alpha: 0.22)
            : Color(hex: 0x18181A, alpha: 0.22)
    }

    var accentSoft: Color {
        isDark
            ? Color(hex: 0xBCAEEA, alpha: 0.16)
            : Color(hex: 0xC33D29, alpha: 0.09)
    }

    var selTint: Color {
        isDark
            ? Color(hex: 0xBCAEEA, alpha: 0.22)
            : Color(hex: 0xC33D29, alpha: 0.13)
    }

    var aiSoft: Color {
        isDark
            ? Color(hex: 0xD4B5FF, alpha: 0.16)
            : Color(hex: 0x683EA1, alpha: 0.10)
    }

    var okSoft: Color {
        isDark
            ? Color(hex: 0x7BC79A, alpha: 0.15)
            : Color(hex: 0x1D6840, alpha: 0.10)
    }

    var guideSoft: Color {
        isDark
            ? Color(hex: 0xE2B868, alpha: 0.14)
            : Color(hex: 0xC38C29, alpha: 0.13)
    }

    // Dark command/code surface tokens
    static let sumiSurface = Color(hex: 0x0D0C12)
    static let sumiSubtle = Color(hex: 0x15131E)
    static let sumiInk = Color(hex: 0xF1F3F7)
    static let sumiMuted = Color(hex: 0xB8BCC8)
    static let sumiAnchor = Color(hex: 0xBCAEEA)
    static let sumiAi = Color(hex: 0xD4B5FF)
    static let sumiBorder = Color(hex: 0xF1F3F7, alpha: 0.14)
    static let vermilion = Color(hex: 0xC33D29)
    static let foldWhite = Color(hex: 0xFDFCF9)

    // UIKit mirrors for TextKit rendering
    var uiBg: UIColor { UIColor(hex: bgHex) }
    var uiInk: UIColor { UIColor(hex: inkHex) }
    var uiInkSoft: UIColor { UIColor(hex: inkSoftHex) }
    var uiInkFaint: UIColor { UIColor(hex: inkFaintHex) }
    var uiAccent: UIColor { UIColor(hex: accentHex) }
    var uiAi: UIColor { UIColor(hex: aiHex) }
    var uiOk: UIColor { UIColor(hex: okHex) }
    var uiGuide: UIColor { UIColor(hex: guideHex) }
    var uiSelTint: UIColor {
        isDark
            ? UIColor(hex: 0xBCAEEA, alpha: 0.22)
            : UIColor(hex: 0xC33D29, alpha: 0.13)
    }

    // Highlight washes (matching src/styles.css --hl-*)
    func highlightColor(for style: MarkStyle) -> Color {
        Color(uiColor: uiHighlightColor(for: style))
    }

    func uiHighlightColor(for style: MarkStyle) -> UIColor {
        if isDark {
            switch style {
            case .gold: return UIColor(hex: 0xF6CE4E, alpha: 0.24)
            case .blue: return UIColor(hex: 0x74B2FA, alpha: 0.24)
            case .green: return UIColor(hex: 0x6CD690, alpha: 0.22)
            case .pink: return UIColor(hex: 0xF088B4, alpha: 0.24)
            case .purple: return UIColor(hex: 0xB092F5, alpha: 0.26)
            case .orange: return UIColor(hex: 0xF8A662, alpha: 0.24)
            case .underline, .none: return .clear
            }
        } else {
            switch style {
            case .gold: return UIColor(hex: 0xF0C648, alpha: 0.34)
            case .blue: return UIColor(hex: 0x5494E0, alpha: 0.26)
            case .green: return UIColor(hex: 0x58C480, alpha: 0.27)
            case .pink: return UIColor(hex: 0xEB80AA, alpha: 0.25)
            case .purple: return UIColor(hex: 0xA484EE, alpha: 0.25)
            case .orange: return UIColor(hex: 0xF29C56, alpha: 0.27)
            case .underline, .none: return .clear
            }
        }
    }

    func swatchFill(for style: MarkStyle) -> Color {
        switch style {
        case .gold: return isDark ? Color(hex: 0xF6CE4E, alpha: 0.55) : Color(hex: 0xF0C648, alpha: 0.62)
        case .blue: return isDark ? Color(hex: 0x74B2FA, alpha: 0.55) : Color(hex: 0x5494E0, alpha: 0.52)
        case .green: return isDark ? Color(hex: 0x6CD690, alpha: 0.55) : Color(hex: 0x58C480, alpha: 0.52)
        case .pink: return isDark ? Color(hex: 0xF088B4, alpha: 0.55) : Color(hex: 0xEB80AA, alpha: 0.52)
        case .purple: return isDark ? Color(hex: 0xB092F5, alpha: 0.55) : Color(hex: 0xA484EE, alpha: 0.52)
        case .orange: return isDark ? Color(hex: 0xF8A662, alpha: 0.55) : Color(hex: 0xF29C56, alpha: 0.52)
        case .underline: return bg
        case .none: return .clear
        }
    }

    // Syntax highlighting palette (Crisp Paper Light / route.bible OLED Dark with purple accent)
    func uiSyntaxColor(for kind: LeafTokenKind) -> UIColor {
        if isDark {
            switch kind {
            case .plain, .bracket: return UIColor(hex: 0xF1F3F7)
            case .comment: return UIColor(hex: 0x848896)
            case .headerKw: return UIColor(hex: 0xB8BCC8)
            case .anchor: return UIColor(hex: 0xBCAEEA)
            case .kw: return UIColor(hex: 0x8ABDF5)
            case .op: return UIColor(hex: 0xF0A169)
            case .ref: return UIColor(hex: 0x7AD8E3)
            case .strongs: return UIColor(hex: 0xE2B868)
            case .string, .regex: return UIColor(hex: 0x8FD19A)
            case .tag: return UIColor(hex: 0xCFC4F3)
            case .blameAi: return UIColor(hex: 0xD4B5FF)
            case .blameHuman: return UIColor(hex: 0x7BC79A)
            case .blameSource: return UIColor(hex: 0x7AD8E3)
            case .date: return UIColor(hex: 0xB8BCC8)
            case .styleGold: return UIColor(hex: 0xF6CE4E)
            case .styleBlue: return UIColor(hex: 0x74B2FA)
            case .styleGreen: return UIColor(hex: 0x7BC79A)
            case .stylePink: return UIColor(hex: 0xF088B4)
            case .stylePurple: return UIColor(hex: 0xBCAEEA)
            case .styleOrange: return UIColor(hex: 0xF8A662)
            case .styleUnderline: return UIColor(hex: 0xBCAEEA)
            case .mdMarker: return uiInkFaint.withAlphaComponent(0.75)
            case .mdBold, .mdItalic, .mdBoldItalic: return UIColor(hex: 0xF1F3F7)
            }
        } else {
            switch kind {
            case .plain, .bracket: return uiInk
            case .comment: return UIColor(hex: 0x847E74)
            case .headerKw: return UIColor(hex: 0x726758)
            case .anchor: return UIColor(hex: 0xC33D29)
            case .kw: return UIColor(hex: 0x2B5998)
            case .op: return UIColor(hex: 0x9A5420)
            case .ref: return UIColor(hex: 0x1F6F78)
            case .strongs: return UIColor(hex: 0x8C5C19)
            case .string, .regex: return UIColor(hex: 0x2F6838)
            case .tag: return UIColor(hex: 0x9D2B1B)
            case .blameAi: return UIColor(hex: 0x683EA1)
            case .blameHuman: return UIColor(hex: 0x1D6840)
            case .blameSource: return UIColor(hex: 0x1F6F78)
            case .date: return UIColor(hex: 0x5C5851)
            case .styleGold: return UIColor(hex: 0x9A6B10)
            case .styleBlue: return UIColor(hex: 0x2663B0)
            case .styleGreen: return UIColor(hex: 0x1D6840)
            case .stylePink: return UIColor(hex: 0xB0386B)
            case .stylePurple: return UIColor(hex: 0x683EA1)
            case .styleOrange: return UIColor(hex: 0xB55A18)
            case .styleUnderline: return UIColor(hex: 0xC33D29)
            case .mdMarker: return uiInkFaint.withAlphaComponent(0.75)
            case .mdBold, .mdItalic, .mdBoldItalic: return uiInk
            }
        }
    }

    static let paper = ThemePalette(
        bgHex: 0xFDFCF9,
        subtleHex: 0xF4F4F2,
        hoverHex: 0xEBEBEA,
        inkHex: 0x18181A,
        inkSoftHex: 0x575654,
        inkFaintHex: 0x6B6A65,
        accentHex: 0xC33D29,
        accentInkHex: 0x9D2B1B,
        aiHex: 0x683EA1,
        okHex: 0x1D6840,
        guideHex: 0x8C5C19,
        isDark: false
    )

    /// route.bible dark palette — true OLED black, clean greys, and soft lavender-purple accent.
    static let ink = ThemePalette(
        bgHex: 0x000000,
        subtleHex: 0x141419,
        hoverHex: 0x1F1E28,
        inkHex: 0xF1F3F7,
        inkSoftHex: 0xB8BCC8,
        inkFaintHex: 0x848896,
        accentHex: 0xBCAEEA,
        accentInkHex: 0xCFC4F3,
        aiHex: 0xD4B5FF,
        okHex: 0x7BC79A,
        guideHex: 0xE2B868,
        isDark: true
    )
}

enum InterleafFonts {
    private static let wghtAxisKey = NSNumber(value: 0x77676874) // 'wght'

    private struct FontCacheKey: Hashable {
        let name: String
        let sizeTenths: Int
        let wght: Int
        let oblique: Bool
    }

    private static let cacheLock = NSLock()
    nonisolated(unsafe) private static var uiFontCache: [FontCacheKey: UIFont] = [:]
    nonisolated(unsafe) private static var swiftUIFontCache: [FontCacheKey: Font] = [:]

    private static func cachedUIFont(
        key: FontCacheKey,
        create: () -> UIFont
    ) -> UIFont {
        cacheLock.lock()
        if let hit = uiFontCache[key] {
            cacheLock.unlock()
            return hit
        }
        cacheLock.unlock()

        let built = create()
        cacheLock.lock()
        if uiFontCache.count >= 512 {
            uiFontCache.removeAll(keepingCapacity: true)
        }
        uiFontCache[key] = built
        cacheLock.unlock()
        return built
    }

    private static func cachedSwiftUIFont(
        key: FontCacheKey,
        create: () -> Font
    ) -> Font {
        cacheLock.lock()
        if let hit = swiftUIFontCache[key] {
            cacheLock.unlock()
            return hit
        }
        cacheLock.unlock()

        let built = create()
        cacheLock.lock()
        if swiftUIFontCache.count >= 512 {
            swiftUIFontCache.removeAll(keepingCapacity: true)
        }
        swiftUIFontCache[key] = built
        cacheLock.unlock()
        return built
    }

    private static func variableUIFont(postScriptName: String, size: CGFloat, wght: CGFloat) -> UIFont? {
        let key = FontCacheKey(
            name: postScriptName,
            sizeTenths: Int((size * 10).rounded()),
            wght: Int(wght.rounded()),
            oblique: false
        )
        cacheLock.lock()
        if let hit = uiFontCache[key] {
            cacheLock.unlock()
            return hit
        }
        cacheLock.unlock()

        guard let base = UIFont(name: postScriptName, size: size) else { return nil }
        let desc = base.fontDescriptor.addingAttributes([
            kCTFontVariationAttribute as UIFontDescriptor.AttributeName: [wghtAxisKey: wght]
        ])
        let built = UIFont(descriptor: desc, size: size)
        cacheLock.lock()
        if uiFontCache.count >= 512 {
            uiFontCache.removeAll(keepingCapacity: true)
        }
        uiFontCache[key] = built
        cacheLock.unlock()
        return built
    }

    private static func wghtValue(for weight: Font.Weight) -> CGFloat {
        switch weight {
        case .medium: return 500
        case .semibold: return 600
        case .bold, .heavy, .black: return 700
        default: return 400
        }
    }

    private static func uiWghtValue(for weight: UIFont.Weight) -> CGFloat {
        if weight.rawValue >= UIFont.Weight.bold.rawValue - 0.01 { return 700 }
        if weight.rawValue >= UIFont.Weight.semibold.rawValue - 0.01 { return 600 }
        if weight.rawValue >= UIFont.Weight.medium.rawValue - 0.01 { return 500 }
        return 400
    }

    // SwiftUI fonts (backed by 4 subsetted Variable Fonts, O(1) cached)
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let psName = italic ? "Newsreader16pt-Italic" : "Newsreader16pt-Regular"
        let maxWght: CGFloat = italic ? 500 : 600
        let wght = min(maxWght, wghtValue(for: weight))
        let key = FontCacheKey(
            name: psName,
            sizeTenths: Int((size * 10).rounded()),
            wght: Int(wght.rounded()),
            oblique: false
        )
        return cachedSwiftUIFont(key: key) {
            if let ui = variableUIFont(postScriptName: psName, size: size, wght: wght) {
                return Font(ui)
            }
            return .system(size: size, weight: weight, design: .serif)
        }
    }

    private static func uiWeight(for weight: Font.Weight) -> UIFont.Weight {
        switch weight {
        case .medium: return .medium
        case .semibold: return .semibold
        case .bold, .heavy, .black: return .bold
        default: return .regular
        }
    }

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let wght = wghtValue(for: weight)
        let key = FontCacheKey(
            name: "SourceSans3-Roman",
            sizeTenths: Int((size * 10).rounded()),
            wght: Int(wght.rounded()),
            oblique: italic
        )
        return cachedSwiftUIFont(key: key) {
            if italic {
                return Font(uiSansFont(size, weight: uiWeight(for: weight), italic: true))
            }
            if let ui = variableUIFont(postScriptName: "SourceSans3-Roman", size: size, wght: wght) {
                return Font(ui)
            }
            return .system(size: size, weight: weight)
        }
    }

    private static func monoPostScriptName(for weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: return "HelixMono-Bold"
        case .semibold: return "HelixMono-SemiBold"
        case .medium: return "HelixMono-Medium"
        default: return "HelixMono-Regular"
        }
    }

    private static func monoPostScriptName(for weight: UIFont.Weight) -> String {
        if weight.rawValue >= UIFont.Weight.bold.rawValue { return "HelixMono-Bold" }
        if weight.rawValue >= UIFont.Weight.semibold.rawValue { return "HelixMono-SemiBold" }
        if weight.rawValue >= UIFont.Weight.medium.rawValue { return "HelixMono-Medium" }
        return "HelixMono-Regular"
    }

    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let psName = monoPostScriptName(for: weight)
        let key = FontCacheKey(
            name: psName,
            sizeTenths: Int((size * 10).rounded()),
            wght: 0,
            oblique: false
        )
        return cachedSwiftUIFont(key: key) {
            let ui = cachedUIFont(key: key) {
                UIFont(name: psName, size: size) ?? UIFont.monospacedSystemFont(ofSize: size, weight: uiWeight(for: weight))
            }
            return Font(ui)
        }
    }

    // UIKit fonts for TextKit (O(1) cached)
    static func uiReadingFont(family: ReaderFontFamily, size: CGFloat) -> UIFont {
        switch family {
        case .serif:
            return variableUIFont(postScriptName: "Newsreader16pt-Regular", size: size, wght: 400)
                ?? UIFont.systemFont(ofSize: size, weight: .regular)
        case .sans:
            return variableUIFont(postScriptName: "SourceSans3-Roman", size: size - 1.0, wght: 400)
                ?? UIFont.systemFont(ofSize: size - 1.0, weight: .regular)
        }
    }

    static func uiVerseNumberFont(vbv: Bool) -> UIFont {
        if vbv {
            return uiMonoFont(11.5, weight: .semibold)
        }
        return variableUIFont(postScriptName: "SourceSans3-Roman", size: 11, wght: 600)
            ?? UIFont.systemFont(ofSize: 11, weight: .semibold)
    }

    static func uiSerifFont(_ size: CGFloat, weight: UIFont.Weight = .regular, italic: Bool = false) -> UIFont {
        let psName = italic ? "Newsreader16pt-Italic" : "Newsreader16pt-Regular"
        let maxWght: CGFloat = italic ? 500 : 600
        let wght = min(maxWght, uiWghtValue(for: weight))
        return variableUIFont(postScriptName: psName, size: size, wght: wght)
            ?? UIFont.systemFont(ofSize: size, weight: weight)
    }

    static func uiSansFont(_ size: CGFloat, weight: UIFont.Weight = .regular, italic: Bool = false) -> UIFont {
        let wght = uiWghtValue(for: weight)
        guard italic else {
            return variableUIFont(postScriptName: "SourceSans3-Roman", size: size, wght: wght)
                ?? UIFont.systemFont(ofSize: size, weight: weight)
        }
        let key = FontCacheKey(
            name: "SourceSans3-Roman",
            sizeTenths: Int((size * 10).rounded()),
            wght: Int(wght.rounded()),
            oblique: true
        )
        return cachedUIFont(key: key) {
            let base = variableUIFont(postScriptName: "SourceSans3-Roman", size: size, wght: wght)
                ?? UIFont.systemFont(ofSize: size, weight: weight)
            let matrix = CGAffineTransform(a: 1, b: 0, c: 0.18, d: 1, tx: 0, ty: 0)
            let desc = base.fontDescriptor.addingAttributes([.matrix: matrix])
            return UIFont(descriptor: desc, size: size)
        }
    }

    static func uiMonoFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        let psName = monoPostScriptName(for: weight)
        let key = FontCacheKey(
            name: psName,
            sizeTenths: Int((size * 10).rounded()),
            wght: 0,
            oblique: false
        )
        return cachedUIFont(key: key) {
            UIFont(name: psName, size: size) ?? UIFont.monospacedSystemFont(ofSize: size, weight: weight)
        }
    }
}

// MARK: - Brand Mark (Canonical 9I Nib — 100×100 viewBox)

struct InterleafBrandMark: View {
    var size: CGFloat = 22
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Canvas { ctx, canvasSize in
            let s = min(canvasSize.width, canvasSize.height) / 100.0
            let tileRect = CGRect(x: 0, y: 0, width: 100 * s, height: 100 * s)
            ctx.fill(
                Path(roundedRect: tileRect, cornerRadius: 22 * s),
                with: .color(ThemePalette.foldWhite)
            )

            ctx.drawLayer { layer in
                layer.translateBy(x: (-0.34 + 50.0) * s, y: (0.15 + 50.0) * s)
                layer.rotate(by: .degrees(14))
                layer.translateBy(x: -50.0 * s, y: -50.0 * s)

                func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                    CGPoint(x: x * s, y: y * s)
                }

                // Sumi ferrule collar
                let collar = CGMutablePath()
                collar.move(to: pt(36, 15))
                collar.addArc(tangent1End: pt(36, 12), tangent2End: pt(61, 12), radius: 3 * s)
                collar.addArc(tangent1End: pt(64, 12), tangent2End: pt(64, 18.7), radius: 3 * s)
                collar.addArc(tangent1End: pt(64, 20.5), tangent2End: pt(37.8, 20.5), radius: 1.8 * s)
                collar.addArc(tangent1End: pt(36, 20.5), tangent2End: pt(36, 15), radius: 1.8 * s)
                collar.closeSubpath()
                layer.fill(Path(collar), with: .color(ThemePalette.sumiInk))

                // Clipped faceted nib silhouette
                let nibClip = CGMutablePath()
                nibClip.move(to: pt(35.947, 25.383))
                nibClip.addArc(tangent1End: pt(36.5, 24), tangent2End: pt(63.5, 24), radius: 2.2 * s)
                nibClip.addArc(tangent1End: pt(63.5, 24), tangent2End: pt(73.5, 49), radius: 2.2 * s)
                nibClip.addArc(tangent1End: pt(73.5, 49), tangent2End: pt(50, 88.5), radius: 3.6 * s)
                nibClip.addArc(tangent1End: pt(50, 88.5), tangent2End: pt(26.5, 49), radius: 2.2 * s)
                nibClip.addArc(tangent1End: pt(26.5, 49), tangent2End: pt(36.5, 24), radius: 3.6 * s)
                nibClip.closeSubpath()

                layer.drawLayer { nib in
                    nib.clip(to: Path(nibClip))

                    // Two-tone Vermilion left & Deep Vermilion right planes
                    var leftBody = Path()
                    leftBody.addLines([pt(15, 20), pt(50, 20), pt(50, 69), pt(15, 63.5)])
                    leftBody.closeSubpath()
                    nib.fill(leftBody, with: .color(ThemePalette.vermilion))

                    var rightBody = Path()
                    rightBody.addLines([pt(50, 20), pt(85, 20), pt(85, 63.5), pt(50, 69)])
                    rightBody.closeSubpath()
                    nib.fill(rightBody, with: .color(Color(hex: 0x942818)))

                    // 14k Gold nib tip
                    var tip = Path()
                    tip.addLines([pt(15, 63.5), pt(50, 69), pt(85, 63.5), pt(50, 92)])
                    tip.closeSubpath()
                    nib.fill(tip, with: .color(Color(hex: 0xC9A24E)))

                    // Fold-White chevron crease
                    var seam = Path()
                    seam.move(to: pt(20, 63.5))
                    seam.addLine(to: pt(50, 69))
                    seam.addLine(to: pt(80, 63.5))
                    nib.stroke(seam, with: .color(ThemePalette.foldWhite), lineWidth: 3 * s)

                    // Budding flame-leaf breather (75% scale centered at 50, 46.5)
                    func fpt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                        pt(50 + (x - 50) * 0.75, 46.5 + (y - 46.5) * 0.75)
                    }
                    var flame = Path()
                    flame.move(to: fpt(51.5, 30.5))
                    flame.addCurve(to: fpt(58.8, 49), control1: fpt(56.2, 37.5), control2: fpt(59, 43))
                    flame.addCurve(to: fpt(50, 59.4), control1: fpt(58.6, 54.8), control2: fpt(54.6, 58.4))
                    flame.addCurve(to: fpt(41.2, 48.5), control1: fpt(44.8, 58.4), control2: fpt(40.8, 54.4))
                    flame.addCurve(to: fpt(43.8, 41.2), control1: fpt(41.4, 45.5), control2: fpt(42.4, 43))
                    flame.addCurve(to: fpt(45.6, 45.4), control1: fpt(43.8, 44), control2: fpt(45, 45.2))
                    flame.addCurve(to: fpt(51.5, 30.5), control1: fpt(45.2, 41.2), control2: fpt(47.6, 35.5))
                    flame.closeSubpath()
                    nib.fill(flame, with: .color(ThemePalette.foldWhite))

                    // Tapered ink slit
                    var slit = Path()
                    slit.addLines([pt(48.4, 53.63), pt(51.6, 53.63), pt(51.0, 90), pt(49.0, 90)])
                    slit.closeSubpath()
                    nib.fill(slit, with: .color(ThemePalette.foldWhite))
                }
            }
        }
        .frame(width: size, height: size)
        .overlay {
            RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
                .strokeBorder(
                    Color(hex: 0x1A1A1A, alpha: colorScheme == .dark ? 0.25 : 0.12),
                    lineWidth: max(0.5, size * 0.015)
                )
        }
        .accessibilityHidden(true)
    }
}

/// Official `route.bible` monochrome brand mark (`viewBox="16 11.5 68 68"`), rendered cleanly
/// as a SwiftUI `Shape` or template `UIImage` for adaptive tinting across Paper and Ink themes.
/// Applies a subtle `+2.5`-unit vertical optical nudge so the bottom-notched diamond sits dead-level
/// alongside SF Symbols (`square.and.arrow.up`, `checkmark.circle`) in toolbars and headers.
struct RouteBibleMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 68.0
        let ox = rect.midX - 34.0 * scale
        let oy = rect.midY - 34.0 * scale + 2.5 * scale
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: ox + (x - 16.0) * scale, y: oy + (y - 11.5) * scale)
        }
        let rOuter: CGFloat = 4.0 * scale
        let rFoot: CGFloat = 2.5 * scale

        var path = Path()

        // Top petal
        path.move(to: p(32.5, 32.5))
        path.addLine(to: p(45.0, 45.0))
        path.addLine(to: p(45.0, 35.0))
        path.addLine(to: p(55.0, 35.0))
        path.addLine(to: p(55.0, 45.0))
        path.addLine(to: p(67.5, 32.5))
        path.addArc(tangent1End: p(50.0, 15.0), tangent2End: p(32.5, 32.5), radius: rOuter)
        path.closeSubpath()

        // Right petal
        path.move(to: p(67.5, 32.5))
        path.addLine(to: p(55.0, 45.0))
        path.addLine(to: p(65.0, 45.0))
        path.addLine(to: p(65.0, 55.0))
        path.addLine(to: p(55.0, 55.0))
        path.addLine(to: p(67.5, 67.5))
        path.addArc(tangent1End: p(85.0, 50.0), tangent2End: p(67.5, 32.5), radius: rOuter)
        path.closeSubpath()

        // Bottom-right leg
        path.move(to: p(67.5, 67.5))
        path.addLine(to: p(55.0, 55.0))
        path.addLine(to: p(55.0, 58.0))
        path.addArc(tangent1End: p(57.839, 77.161), tangent2End: p(67.5, 67.5), radius: rFoot)
        path.closeSubpath()

        // Bottom-left leg
        path.move(to: p(32.5, 67.5))
        path.addArc(tangent1End: p(42.161, 77.161), tangent2End: p(45.0, 58.0), radius: rFoot)
        path.addLine(to: p(45.0, 58.0))
        path.addLine(to: p(45.0, 55.0))
        path.closeSubpath()

        // Left petal
        path.move(to: p(32.5, 67.5))
        path.addLine(to: p(45.0, 55.0))
        path.addLine(to: p(35.0, 55.0))
        path.addLine(to: p(35.0, 45.0))
        path.addLine(to: p(45.0, 45.0))
        path.addLine(to: p(32.5, 32.5))
        path.addArc(tangent1End: p(15.0, 50.0), tangent2End: p(32.5, 67.5), radius: rOuter)
        path.closeSubpath()

        return path
    }

    static func uiImage(pointSize: CGFloat = 16) -> UIImage {
        let size = CGSize(width: pointSize, height: pointSize)
        let renderer = UIGraphicsImageRenderer(size: size)
        let img = renderer.image { ctx in
            let rect = CGRect(origin: .zero, size: size)
            let cgPath = RouteBibleMarkShape().path(in: rect).cgPath
            ctx.cgContext.addPath(cgPath)
            ctx.cgContext.setFillColor(UIColor.label.cgColor)
            ctx.cgContext.fillPath()
        }
        return img.withRenderingMode(.alwaysTemplate)
    }
}

struct RouteBibleIcon: View {
    var size: CGFloat = 15

    var body: some View {
        RouteBibleMarkShape()
            .fill(.primary)
            .frame(width: size, height: size)
            .alignmentGuide(.firstTextBaseline) { d in d.height * 0.85 }
            .alignmentGuide(.lastTextBaseline) { d in d.height * 0.85 }
            .accessibilityHidden(true)
    }
}

/// Crisp 4-line canonical `.leaf` block formatting glyph (flush `@REF`, two indented lines,
/// flush anchor), matching Web's `I.format` SVG icon with zero AI/sparkles ambiguity.
struct LeafFormatIcon: View {
    var size: CGFloat = 13

    var body: some View {
        Canvas { ctx, canvasSize in
            let s = min(canvasSize.width, canvasSize.height) / 256.0
            let ox = (canvasSize.width - 256.0 * s) / 2.0
            let oy = (canvasSize.height - 256.0 * s) / 2.0
            let barH = max(1.4, 18.0 * s)
            let radius = barH / 2.0
            let bars: [(CGFloat, CGFloat, CGFloat)] = [
                (40, 176, 64),
                (88, 208, 108),
                (88, 176, 152),
                (40, 144, 196),
            ]
            for (x0, x1, cy) in bars {
                let rect = CGRect(
                    x: ox + x0 * s,
                    y: oy + cy * s - barH / 2.0,
                    width: (x1 - x0) * s,
                    height: barH
                )
                let path = Path(roundedRect: rect, cornerRadius: radius)
                ctx.fill(path, with: .foreground)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Soft ground fade at the bottom of scrollable reading/editor surfaces so scrolled lines
/// dissolve smoothly behind the floating Liquid Glass dock and never appear sliced in half
/// underneath the pill or along the home-indicator edge.
struct BottomReadingVeil: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let color: Color
    let dockHidden: Bool

    var body: some View {
        LinearGradient(
            stops: dockHidden
                ? [
                    .init(color: color.opacity(0), location: 0.0),
                    .init(color: color.opacity(0.92), location: 0.56),
                    .init(color: color, location: 0.72),
                    .init(color: color, location: 1.0),
                ]
                : [
                    .init(color: color.opacity(0), location: 0.0),
                    .init(color: color.opacity(0.84), location: 0.36),
                    .init(color: color, location: 0.52),
                    .init(color: color, location: 1.0),
                ],
            startPoint: .top,
            endPoint: .bottom
        )
        .frame(height: dockHidden ? 48 : 98)
        .animation(reduceMotion ? nil : InterleafMotion.dockSpring, value: dockHidden)
        .allowsHitTesting(false)
    }
}

extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1.0) {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b, alpha: alpha)
    }
}
