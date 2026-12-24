import SnapLogCore
import SwiftUI

/// `slotChooser`: the four parts of the day in a row, the one pressed holding the entry. The Log screen
/// and the meal editor both show it. An entry made before the parts of the day may have none, and then
/// none is pressed until one is chosen.
///
/// At the accessibility text sizes the four go one under the other, each the whole width: in a row each
/// has a quarter of it, and "Breakfast" was cut to "Br...".
struct SlotChooser: View {
    @Binding var slot: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 6))
            : AnyLayout(HStackLayout(spacing: 6))
        layout {
            ForEach(Slots.all, id: \.id) { part in
                let on = part.id == slot
                Button { slot = part.id } label: {
                    Text(part.label)
                        .font(.callout)
                        .fontWeight(on ? .semibold : .regular)
                        .foregroundStyle(on ? Theme.brandInk : Theme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .padding(.horizontal, 6)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(on ? Theme.brand : Theme.card, in: RoundedRectangle(cornerRadius: 12))
                        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Theme.brand : Theme.line, lineWidth: 1) }
                        .contentShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Which part of the day")
    }
}
