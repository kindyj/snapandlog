import SwiftUI

/// A field with its name above it: `label` and `input` in public/style.css. The visible name is hidden
/// from VoiceOver, so give the field the same words with `.accessibilityLabel`.
struct LabelledField<Input: View>: View {
    private let label: String
    private let input: Input

    init(label: String, @ViewBuilder input: () -> Input) {
        self.label = label
        self.input = input()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            input
                .foregroundStyle(Theme.ink)
                .padding(10)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line, lineWidth: 1) }
        }
    }
}
