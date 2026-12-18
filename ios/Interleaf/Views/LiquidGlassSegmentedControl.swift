import SwiftUI

/// Reusable Paper & Ink segmented control for sheets and inline cards
/// (flat recessed track, single-hairline active thumb, zero Liquid Glass gloss).
/// Reserves iOS 26 Liquid Glass strictly for the floating dock pill and FAB over scrolling content.
struct LiquidGlassSegmentedControl<Value: Hashable, Label: View>: View {
    struct Option: Identifiable {
        let value: Value
        let label: () -> Label
        var id: Value { value }
    }

    @Binding var selection: Value
    let options: [Option]
    let palette: ThemePalette
    var height: CGFloat = 34
    var compact: Bool = false

    @Namespace private var thumbNS

    init(
        selection: Binding<Value>,
        palette: ThemePalette,
        height: CGFloat = 34,
        compact: Bool = false,
        options: [(Value, () -> Label)]
    ) {
        self._selection = selection
        self.palette = palette
        self.height = height
        self.compact = compact
        self.options = options.map { Option(value: $0.0, label: $0.1) }
    }

    var body: some View {
        let trackRadius: CGFloat = compact ? 8 : 9
        let thumbRadius: CGFloat = compact ? 6 : 7
        let trackFill = palette.isDark
            ? Color(hex: 0x0D0D12)
            : palette.hover.opacity(0.85)
        let thumbFill = palette.isDark
            ? Color(hex: 0x262630)
            : palette.cardBg

        HStack(spacing: 2) {
            ForEach(options) { opt in
                let isSelected = selection == opt.value
                Button {
                    guard selection != opt.value else { return }
                    InterleafHaptics.select()
                    withAnimation(.easeOut(duration: 0.16)) {
                        selection = opt.value
                    }
                } label: {
                    opt.label()
                        .font(InterleafFonts.ui(compact ? 12.5 : 13.5, weight: .medium))
                        .foregroundStyle(isSelected ? palette.ink : palette.inkSoft)
                        .lineLimit(1)
                        .padding(.horizontal, compact ? 10 : 12)
                        .frame(maxWidth: compact ? nil : .infinity)
                        .frame(height: height - 4)
                        .background {
                            if isSelected {
                                RoundedRectangle(cornerRadius: thumbRadius, style: .continuous)
                                    .fill(thumbFill)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: thumbRadius, style: .continuous)
                                            .stroke(palette.border, lineWidth: 1)
                                    )
                                    .matchedGeometryEffect(id: "segThumb", in: thumbNS)
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .frame(height: height)
        .background(trackFill, in: RoundedRectangle(cornerRadius: trackRadius, style: .continuous))
    }
}
