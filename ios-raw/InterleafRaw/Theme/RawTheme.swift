import SwiftUI
import UIKit

enum RawAppTheme: String, CaseIterable, Codable, Sendable {
    case paper
    case ink

    var colorScheme: ColorScheme {
        self == .paper ? .light : .dark
    }

    var palette: RawPalette {
        self == .paper ? .paper : .ink
    }
}

/// Exact `DESIGN.md` tokens (`Uncut Washi Sheet` Paper & Ink + Matte Sumi Ink RAW surface).
struct RawPalette: Sendable {
    let isDark: Bool
    let bg: Color
    let subtle: Color
    let hover: Color
    let border: Color
    let borderStrong: Color
    let ink: Color
    let inkSoft: Color
    let inkFaint: Color
    let accent: Color
    let accentInk: Color
    let accentSoft: Color
    let ai: Color
    let aiSoft: Color
    let ok: Color
    let okSoft: Color
    let guide: Color
    let guideSoft: Color
    let onAccent: Color

    let hlGold: Color
    let hlBlue: Color
    let hlGreen: Color
    let hlPink: Color
    let hlPurple: Color
    let hlOrange: Color

    // Matte Sumi Ink RAW surface (always full-bleed #1B1A18 per DESIGN.md §1)
    static let sumiBg = Color(rawHex: 0x1B1A18)
    static let sumiGutter = Color(rawHex: 0x171614)
    static let sumiBorder = Color(rawHex: 0xF2EDE2, alpha: 0.12)
    static let sumiText = Color(rawHex: 0xF2EDE2)
    static let sumiMuted = Color(rawHex: 0xA8A094)
    static let sumiFaint = Color(rawHex: 0x787167)
    static let sumiAnchor = Color(rawHex: 0xF07867)
    static let sumiAi = Color(rawHex: 0xC2A0F2)
    static let sumiOk = Color(rawHex: 0x6CD09A)
    static let sumiGuide = Color(rawHex: 0xE2B868)
    static let sumiErr = Color(rawHex: 0xF07867)

    static let paper = RawPalette(
        isDark: false,
        bg: Color(rawHex: 0xFDFCF9),
        subtle: Color(rawHex: 0xF4F2EC),
        hover: Color(rawHex: 0xEAE7DF),
        border: Color(rawHex: 0x18181A, alpha: 0.11),
        borderStrong: Color(rawHex: 0x18181A, alpha: 0.22),
        ink: Color(rawHex: 0x18181A),
        inkSoft: Color(rawHex: 0x575654),
        inkFaint: Color(rawHex: 0x6B6A65),
        accent: Color(rawHex: 0xC33D29),
        accentInk: Color(rawHex: 0x9D2B1B),
        accentSoft: Color(rawHex: 0xC33D29, alpha: 0.10),
        ai: Color(rawHex: 0x683EA1),
        aiSoft: Color(rawHex: 0x683EA1, alpha: 0.10),
        ok: Color(rawHex: 0x1D6840),
        okSoft: Color(rawHex: 0x1D6840, alpha: 0.10),
        guide: Color(rawHex: 0x8C5C19),
        guideSoft: Color(rawHex: 0x8C5C19, alpha: 0.10),
        onAccent: Color(rawHex: 0xFDFCF9),
        hlGold: Color(rawHex: 0xC38C29, alpha: 0.22),
        hlBlue: Color(rawHex: 0x5494E0, alpha: 0.24),
        hlGreen: Color(rawHex: 0x2E9960, alpha: 0.22),
        hlPink: Color(rawHex: 0xD4558B, alpha: 0.21),
        hlPurple: Color(rawHex: 0x8B5EC4, alpha: 0.21),
        hlOrange: Color(rawHex: 0xD97636, alpha: 0.22)
    )

    static let ink = RawPalette(
        isDark: true,
        bg: Color(rawHex: 0x1B1A18),
        subtle: Color(rawHex: 0x23211E),
        hover: Color(rawHex: 0x2C2925),
        border: Color(rawHex: 0xF2EDE2, alpha: 0.13),
        borderStrong: Color(rawHex: 0xF2EDE2, alpha: 0.24),
        ink: Color(rawHex: 0xF2EDE2),
        inkSoft: Color(rawHex: 0xA8A094),
        inkFaint: Color(rawHex: 0x928B80),
        accent: Color(rawHex: 0xF07867),
        accentInk: Color(rawHex: 0xF07867),
        accentSoft: Color(rawHex: 0xF07867, alpha: 0.14),
        ai: Color(rawHex: 0xC2A0F2),
        aiSoft: Color(rawHex: 0xC2A0F2, alpha: 0.14),
        ok: Color(rawHex: 0x6CD09A),
        okSoft: Color(rawHex: 0x6CD09A, alpha: 0.14),
        guide: Color(rawHex: 0xE2B868),
        guideSoft: Color(rawHex: 0xE2B868, alpha: 0.14),
        onAccent: Color(rawHex: 0x1B1A18),
        hlGold: Color(rawHex: 0xE2B868, alpha: 0.25),
        hlBlue: Color(rawHex: 0x7AB8F5, alpha: 0.25),
        hlGreen: Color(rawHex: 0x6CD09A, alpha: 0.24),
        hlPink: Color(rawHex: 0xF08DBB, alpha: 0.25),
        hlPurple: Color(rawHex: 0xC2A0F2, alpha: 0.25),
        hlOrange: Color(rawHex: 0xF09D67, alpha: 0.25)
    )

    func wash(for style: RawMarkStyle) -> Color? {
        switch style {
        case .gold: return hlGold
        case .blue: return hlBlue
        case .green: return hlGreen
        case .pink: return hlPink
        case .purple: return hlPurple
        case .orange: return hlOrange
        case .underline, .none: return nil
        }
    }

    func uiWash(for style: RawMarkStyle) -> UIColor? {
        guard let c = wash(for: style) else { return nil }
        return UIColor(c)
    }

    func swatch(for style: RawMarkStyle) -> Color {
        if isDark {
            switch style {
            case .gold: return Color(rawHex: 0xE2B868)
            case .blue: return Color(rawHex: 0x7AB8F5)
            case .green: return Color(rawHex: 0x6CD09A)
            case .pink: return Color(rawHex: 0xF08DBB)
            case .purple: return Color(rawHex: 0xC2A0F2)
            case .orange: return Color(rawHex: 0xF09D67)
            case .underline, .none: return inkSoft
            }
        } else {
            switch style {
            case .gold: return Color(rawHex: 0x8C5C19)
            case .blue: return Color(rawHex: 0x1D5C96)
            case .green: return Color(rawHex: 0x1D6840)
            case .pink: return Color(rawHex: 0x9E2A5E)
            case .purple: return Color(rawHex: 0x683EA1)
            case .orange: return Color(rawHex: 0xA64B17)
            case .underline, .none: return inkSoft
            }
        }
    }
}

enum RawFonts {
    static func serif(_ size: CGFloat, italic: Bool = false) -> Font {
        let name = italic ? "Newsreader-Italic" : "Newsreader-Regular"
        if UIFont(name: name, size: size) != nil {
            return .custom(name, size: size)
        }
        return .system(size: size, design: .serif)
    }

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name = (weight == .semibold || weight == .bold) ? "SourceSans3-SemiBold" : "SourceSans3-Regular"
        if UIFont(name: name, size: size) != nil {
            return .custom(name, size: size)
        }
        return .system(size: size, weight: weight)
    }

    static func mono(_ size: CGFloat, bold: Bool = false) -> Font {
        let name = bold ? "HelixMono-Bold" : "HelixMono-Regular"
        if UIFont(name: name, size: size) != nil {
            return .custom(name, size: size).monospacedDigit()
        }
        return .system(size: size, weight: bold ? .bold : .regular, design: .monospaced).monospacedDigit()
    }

    static func uiMono(_ size: CGFloat, bold: Bool = false) -> UIFont {
        let name = bold ? "HelixMono-Bold" : "HelixMono-Regular"
        if let f = UIFont(name: name, size: size) { return f }
        return UIFont.monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular)
    }

    static func uiSerif(_ size: CGFloat, italic: Bool = false) -> UIFont {
        let name = italic ? "Newsreader-Italic" : "Newsreader-Regular"
        if let f = UIFont(name: name, size: size) { return f }
        if let desc = UIFontDescriptor.preferredFontDescriptor(withTextStyle: .body).withDesign(.serif) {
            return UIFont(descriptor: desc, size: size)
        }
        return UIFont.systemFont(ofSize: size)
    }
}

@MainActor
enum RawHaptics {
    static func light() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    static func selection() {
        UISelectionFeedbackGenerator().selectionChanged()
    }
}

extension Color {
    init(rawHex hex: UInt32, alpha: Double = 1.0) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0,
            opacity: alpha
        )
    }
}

extension UIColor {
    convenience init(rawHex hex: UInt32, alpha: CGFloat = 1.0) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255.0,
            green: CGFloat((hex >> 8) & 0xFF) / 255.0,
            blue: CGFloat(hex & 0xFF) / 255.0,
            alpha: alpha
        )
    }
}
