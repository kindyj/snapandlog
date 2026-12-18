import SwiftUI

/// A box to tick with its words beside it, the whole line a tap target: `label.agree` in
/// public/style.css. VoiceOver reads the words, then whether it is ticked.
struct CheckBox: View {
    private let text: String
    @Binding private var isOn: Bool
    private let id: String

    /// `id` is the accessibility identifier a UI test finds it by, as the page's input has an id.
    init(_ text: String, isOn: Binding<Bool>, id: String) {
        self.text = text
        _isOn = isOn
        self.id = id
    }

    var body: some View {
        Button {
            isOn.toggle()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: isOn ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(isOn ? Theme.brand : Theme.muted)
                Text(text)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
        .accessibilityValue(isOn ? "Ticked" : "Not ticked")
        .accessibilityAddTraits(.isToggle)
        .accessibilityIdentifier(id)
    }
}
