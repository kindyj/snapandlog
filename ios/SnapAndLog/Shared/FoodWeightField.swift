import SnapLogCore
import SwiftUI

/// `weightField` in public/app.js: the weight of the food as typed, its unit, and the line saying what will
/// be sent or why not. The Log screen has it, and the editor of an unsaved estimate. Changing the unit
/// keeps the number as typed: the person is correcting the unit, not the amount. The unit chosen is
/// remembered on this phone (`FoodWeight.unitKey`).
///
/// The field is `<id>-weight` to the UI tests, and the unit's menu `<id>-unit`.
struct FoodWeightField<Focus: Hashable>: View {
    @Binding private var weight: String
    @Binding private var unit: String
    private let field: Focus
    private let focus: FocusState<Focus?>.Binding
    private let id: String
    @Environment(\.dynamicTypeSize) private var typeSize

    init(weight: Binding<String>, unit: Binding<String>, field: Focus, focus: FocusState<Focus?>.Binding, id: String) {
        _weight = weight
        _unit = unit
        self.field = field
        self.focus = focus
        self.id = id
    }

    var body: some View {
        // Side by side the menu's "oz (ounces)" is squeezed to a few letters a line at the accessibility
        // text sizes and runs out of the box, so there the field and the menu stack, as the amount row does
        // (ProductAmountView). `fixedSize` lets the box take the height its content needs.
        let row = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        return VStack(alignment: .leading, spacing: 6) {
            LabelledField(label: "Weight of the food, without the plate (optional)") {
                row {
                    TextField("Weight of the food, without the plate (optional)", text: $weight, prompt: Theme.placeholder("e.g. 350"))
                        .keyboardType(.decimalPad)
                        .accessibilityLabel("Weight of the food, without the plate (optional)")
                        .accessibilityIdentifier("\(id)-weight")
                        .focused(focus, equals: field)
                    unitMenu
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if let line = FoodWeight.fieldLine(weight, unit: unit) {
                if line.isError {
                    ErrorLine(line.text)
                } else {
                    Text(line.text)
                        .font(.subheadline)
                        .foregroundStyle(Theme.muted)
                }
            }
        }
    }

    /// How a unit is written: "oz (ounces)".
    private func unitText(_ name: String) -> String {
        FoodWeight.units.first { $0.id == name }.map { "\($0.id) (\($0.name))" } ?? name
    }

    /// The unit's menu. At the accessibility text sizes a menu `Picker` draws "oz (ounces)" on two lines but
    /// reports the height of one, so its second line is cut off by the box. There the menu is a `Menu` whose
    /// label may take as many lines as it needs; its choices are the same picker. A `Menu` does not say what
    /// is chosen to VoiceOver as the `Picker` does, so it says it as its value.
    private var unitMenu: some View {
        unitControl
            .tint(Theme.ink)
            .accessibilityIdentifier("\(id)-unit")
            .onChange(of: unit) { _, chosen in
                UserDefaults.standard.set(chosen, forKey: FoodWeight.unitKey)
            }
    }

    @ViewBuilder private var unitControl: some View {
        let choices = Picker("Unit of weight", selection: $unit) {
            ForEach(FoodWeight.units, id: \.id) { unit in
                Text(unitText(unit.id)).tag(unit.id)
            }
        }
        if typeSize.isAccessibilitySize {
            Menu {
                choices
            } label: {
                HStack(spacing: 8) {
                    Text(unitText(unit))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.footnote)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityLabel("Unit of weight")
            .accessibilityValue(unitText(unit))
        } else {
            choices.pickerStyle(.menu)
        }
    }
}
