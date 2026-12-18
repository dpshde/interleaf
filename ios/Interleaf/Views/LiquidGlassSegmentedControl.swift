import SwiftUI

/// Reusable iOS 26 Liquid Glass segmented capsule control with a spring-animated
/// matched-geometry sliding glass thumb and tactile selection haptics.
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
        GlassEffectContainer(spacing: 2) {
            HStack(spacing: 2) {
                ForEach(options) { opt in
                    let isSelected = selection == opt.value
                    Button {
                        guard selection != opt.value else { return }
                        InterleafHaptics.select()
                        withAnimation(.spring(duration: 0.28, bounce: 0.14)) {
                            selection = opt.value
                        }
                    } label: {
                        opt.label()
                            .font(InterleafFonts.ui(compact ? 12.5 : 13.5, weight: isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? palette.ink : palette.inkSoft)
                            .lineLimit(1)
                            .padding(.horizontal, compact ? 11 : 12)
                            .frame(maxWidth: compact ? nil : .infinity)
                            .frame(height: height - 4)
                            .background {
                                if isSelected {
                                    Capsule()
                                        .fill(.clear)
                                        .glassEffect(.regular.interactive(), in: .capsule)
                                        .matchedGeometryEffect(id: "glassThumb", in: thumbNS)
                                }
                            }
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(2)
            .frame(height: height)
            .glassEffect(.regular, in: .capsule)
        }
    }
}
