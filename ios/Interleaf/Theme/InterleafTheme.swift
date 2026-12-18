import CoreText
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
            }
        }
    }

    static let paper = ThemePalette(
        bgHex: 0xFDFCF9,
        subtleHex: 0xF4F4F2,
        hoverHex: 0xEBEBEA,
        inkHex: 0x18181A,
        inkSoftHex: 0x575654,
        inkFaintHex: 0x7D7C78,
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

    private static func variableUIFont(postScriptName: String, size: CGFloat, wght: CGFloat) -> UIFont? {
        guard let base = UIFont(name: postScriptName, size: size) else { return nil }
        let desc = base.fontDescriptor.addingAttributes([
            kCTFontVariationAttribute as UIFontDescriptor.AttributeName: [wghtAxisKey: wght]
        ])
        return UIFont(descriptor: desc, size: size)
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

    // SwiftUI fonts (backed by 4 subsetted Variable Fonts)
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let psName = italic ? "Newsreader16pt-Italic" : "Newsreader16pt-Regular"
        let maxWght: CGFloat = italic ? 500 : 600
        let wght = min(maxWght, wghtValue(for: weight))
        if let ui = variableUIFont(postScriptName: psName, size: size, wght: wght) {
            return Font(ui)
        }
        return .system(size: size, weight: weight, design: .serif)
    }

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        if let ui = variableUIFont(postScriptName: "SourceSans3-Roman", size: size, wght: wghtValue(for: weight)) {
            return Font(ui)
        }
        return .system(size: size, weight: weight)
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
        if let ui = UIFont(name: monoPostScriptName(for: weight), size: size) {
            return Font(ui)
        }
        return .system(size: size, weight: weight, design: .monospaced)
    }

    // UIKit fonts for TextKit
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

    static func uiSansFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        variableUIFont(postScriptName: "SourceSans3-Roman", size: size, wght: uiWghtValue(for: weight))
            ?? UIFont.systemFont(ofSize: size, weight: weight)
    }

    static func uiMonoFont(_ size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        UIFont(name: monoPostScriptName(for: weight), size: size)
            ?? UIFont.monospacedSystemFont(ofSize: size, weight: weight)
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
