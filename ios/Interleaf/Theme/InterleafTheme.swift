import SwiftUI
import UIKit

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

    /// Native iOS inset-grouped sheet ground (slightly warmer than page canvas in Paper, deeper sumi in Ink).
    var sheetBg: Color {
        isDark ? Color(hex: 0x151412) : Color(hex: 0xF3EFE5)
    }

    /// Elevated luminous Fold-White vellum slip for notes & grouped sheet rows (never muddy beige).
    var cardBg: Color {
        isDark ? Color(hex: 0x24221F) : Color(hex: 0xFFFEFA)
    }

    /// Crisp hairline framing elevated paper cards.
    var cardBorder: Color {
        isDark
            ? Color(hex: 0xF2EDE2, alpha: 0.11)
            : Color(hex: 0x1A1A1A, alpha: 0.09)
    }

    /// Soft physical paper-lift shadow for vellum note cards.
    var cardShadow: Color {
        isDark
            ? Color.black.opacity(0.32)
            : Color(red: 28.0 / 255.0, green: 24.0 / 255.0, blue: 20.0 / 255.0).opacity(0.065)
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
            ? Color(hex: 0xF2EDE2, alpha: 0.13)
            : Color(hex: 0x1A1A1A, alpha: 0.13)
    }

    var borderStrong: Color {
        isDark
            ? Color(hex: 0xF2EDE2, alpha: 0.24)
            : Color(hex: 0x1A1A1A, alpha: 0.24)
    }

    var accentSoft: Color {
        isDark
            ? Color(hex: 0xF07867, alpha: 0.15)
            : Color(hex: 0xC33D29, alpha: 0.09)
    }

    var selTint: Color {
        isDark
            ? Color(hex: 0xF07867, alpha: 0.22)
            : Color(hex: 0xC33D29, alpha: 0.13)
    }

    var aiSoft: Color {
        isDark
            ? Color(hex: 0xC2A0F2, alpha: 0.16)
            : Color(hex: 0x683EA1, alpha: 0.10)
    }

    var okSoft: Color {
        isDark
            ? Color(hex: 0x6CD09A, alpha: 0.15)
            : Color(hex: 0x1D6840, alpha: 0.10)
    }

    var guideSoft: Color {
        isDark
            ? Color(hex: 0xE2B868, alpha: 0.14)
            : Color(hex: 0xC38C29, alpha: 0.13)
    }

    // Matte Sumi Ink command header / source pane (shared across Paper & Ink)
    static let sumiSurface = Color(hex: 0x1B1A18)
    static let sumiSubtle = Color(hex: 0x252320)
    static let sumiInk = Color(hex: 0xF2EDE2)
    static let sumiMuted = Color(hex: 0xA8A094)
    static let sumiAnchor = Color(hex: 0xF07867)
    static let sumiAi = Color(hex: 0xC2A0F2)
    static let sumiBorder = Color(hex: 0xF2EDE2, alpha: 0.18)
    static let vermilion = Color(hex: 0xC33D29)
    static let foldWhite = Color(hex: 0xF8F6E7)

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
            ? UIColor(hex: 0xF07867, alpha: 0.22)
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
            case .underline: return .clear
            }
        } else {
            switch style {
            case .gold: return UIColor(hex: 0xF0C648, alpha: 0.34)
            case .blue: return UIColor(hex: 0x5494E0, alpha: 0.26)
            case .green: return UIColor(hex: 0x58C480, alpha: 0.27)
            case .pink: return UIColor(hex: 0xEB80AA, alpha: 0.25)
            case .purple: return UIColor(hex: 0xA484EE, alpha: 0.25)
            case .orange: return UIColor(hex: 0xF29C56, alpha: 0.27)
            case .underline: return .clear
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
        }
    }

    // Syntax highlighting palette (Paper Light / Matte Sumi Ink)
    func uiSyntaxColor(for kind: LeafTokenKind) -> UIColor {
        if isDark {
            switch kind {
            case .plain, .bracket: return UIColor(hex: 0xF2EDE2)
            case .comment: return UIColor(hex: 0x787167)
            case .headerKw: return UIColor(hex: 0xA8A094)
            case .anchor: return UIColor(hex: 0xF07867)
            case .kw: return UIColor(hex: 0x7DB4F0)
            case .op: return UIColor(hex: 0xF0A169)
            case .ref: return UIColor(hex: 0x6BD4DF)
            case .strongs: return UIColor(hex: 0xE2B868)
            case .string, .regex: return UIColor(hex: 0x8FD18B)
            case .tag: return UIColor(hex: 0xF07867)
            case .blameAi: return UIColor(hex: 0xC2A0F2)
            case .blameHuman: return UIColor(hex: 0x6CD09A)
            case .blameSource: return UIColor(hex: 0x6BD4DF)
            case .date: return UIColor(hex: 0xA8A094)
            case .styleGold: return UIColor(hex: 0xF6CE4E)
            case .styleBlue: return UIColor(hex: 0x74B2FA)
            case .styleGreen: return UIColor(hex: 0x6CD690)
            case .stylePink: return UIColor(hex: 0xF088B4)
            case .stylePurple: return UIColor(hex: 0xC2A0F2)
            case .styleOrange: return UIColor(hex: 0xF8A662)
            case .styleUnderline: return UIColor(hex: 0xF07867)
            }
        } else {
            switch kind {
            case .plain, .bracket: return UIColor(hex: 0x1A1A1A)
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
            }
        }
    }

    static let paper = ThemePalette(
        bgHex: 0xFAF8F1,
        subtleHex: 0xF2EDE2,
        hoverHex: 0xEAE3D4,
        inkHex: 0x1A1A1A,
        inkSoftHex: 0x5C5851,
        inkFaintHex: 0x847E74,
        accentHex: 0xC33D29,
        accentInkHex: 0x9D2B1B,
        aiHex: 0x683EA1,
        okHex: 0x1D6840,
        guideHex: 0x8C5C19,
        isDark: false
    )

    static let ink = ThemePalette(
        bgHex: 0x1B1A18,
        subtleHex: 0x23211E,
        hoverHex: 0x2C2925,
        inkHex: 0xF2EDE2,
        inkSoftHex: 0xA8A094,
        inkFaintHex: 0x787167,
        accentHex: 0xF07867,
        accentInkHex: 0xF07867,
        aiHex: 0xC2A0F2,
        okHex: 0x6CD09A,
        guideHex: 0xE2B868,
        isDark: true
    )
}

enum InterleafFonts {
    // SwiftUI fonts
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let name: String
        if italic {
            name = weight == .medium || weight == .semibold || weight == .bold
                ? "Newsreader-MediumItalic"
                : "Newsreader-Italic"
        } else {
            switch weight {
            case .medium: name = "Newsreader-Medium"
            case .semibold, .bold: name = "Newsreader-SemiBold"
            default: name = "Newsreader-Regular"
            }
        }
        return .custom(name, size: size)
    }

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name: String
        switch weight {
        case .medium: name = "SourceSans3-Medium"
        case .semibold: name = "SourceSans3-SemiBold"
        case .bold: name = "SourceSans3-Bold"
        default: name = "SourceSans3-Regular"
        }
        return .custom(name, size: size)
    }

    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name: String
        switch weight {
        case .medium: name = "JetBrainsMono-Medium"
        case .semibold: name = "JetBrainsMono-SemiBold"
        case .bold: name = "JetBrainsMono-Bold"
        default: name = "JetBrainsMono-Regular"
        }
        return .custom(name, size: size)
    }

    // UIKit fonts for TextKit
    static func uiReadingFont(family: ReaderFontFamily, size: CGFloat) -> UIFont {
        switch family {
        case .serif:
            return UIFont(name: "Newsreader-Regular", size: size)
                ?? UIFont.systemFont(ofSize: size, weight: .regular)
        case .sans:
            return UIFont(name: "SourceSans3-Regular", size: size - 1.0)
                ?? UIFont.systemFont(ofSize: size - 1.0, weight: .regular)
        }
    }

    static func uiVerseNumberFont(vbv: Bool) -> UIFont {
        if vbv {
            return UIFont(name: "JetBrainsMono-SemiBold", size: 11.5)
                ?? UIFont.monospacedSystemFont(ofSize: 11.5, weight: .semibold)
        }
        return UIFont(name: "SourceSans3-SemiBold", size: 11)
            ?? UIFont.systemFont(ofSize: 11, weight: .semibold)
    }

    static func uiSansFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        let name: String
        switch weight {
        case .medium: name = "SourceSans3-Medium"
        case .semibold: name = "SourceSans3-SemiBold"
        case .bold: name = "SourceSans3-Bold"
        default: name = "SourceSans3-Regular"
        }
        return UIFont(name: name, size: size) ?? UIFont.systemFont(ofSize: size, weight: weight)
    }

    static func uiMonoFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        let name: String
        switch weight {
        case .medium: name = "JetBrainsMono-Medium"
        case .semibold: name = "JetBrainsMono-SemiBold"
        case .bold: name = "JetBrainsMono-Bold"
        default: name = "JetBrainsMono-Regular"
        }
        return UIFont(name: name, size: size) ?? UIFont.monospacedSystemFont(ofSize: size, weight: weight)
    }
}

// MARK: - Brand & Minimal Stroke Vector Icons (Zero Emojis — DESIGN.md §1)

struct InterleafBrandMark: View {
    var size: CGFloat = 22

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
                .fill(ThemePalette.vermilion)
            InterleafCreaseGlyph()
                .stroke(ThemePalette.foldWhite, style: StrokeStyle(lineWidth: max(1.1, size * 0.065), lineCap: .square))
                .padding(size * 0.16)
        }
        .frame(width: size, height: size)
    }
}

struct InterleafCreaseGlyph: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.addRect(rect)
        // Vertical & horizontal fold creases
        p.move(to: CGPoint(x: rect.midX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        p.move(to: CGPoint(x: rect.minX, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        // Diagonal fold lines
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return p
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
