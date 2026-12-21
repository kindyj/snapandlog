import SwiftUI

/// One of the buttons under a photo ("Change photo" and "Remove"), or the label screen's "Add a photo":
/// `button` in public/style.css, on the card's colour with a line around it, its words whole. The label of
/// a `Button` or a `PhotoPicker`, not a button itself.
struct PhotoRowButton: View {
    private let title: String
    private let ink: Color
    private let wide: Bool

    init(_ title: String, ink: Color, wide: Bool) {
        self.title = title
        self.ink = ink
        self.wide = wide
    }

    var body: some View {
        Text(title)
            .foregroundStyle(ink)
            // In the largest text "Change photo" goes onto two lines, as the page's button does, and
            // "Remove" keeps its width, so neither is cut short.
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: !wide, vertical: false)
            .padding(.horizontal, 14)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 46, maxHeight: .infinity)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 1) }
            .contentShape(RoundedRectangle(cornerRadius: 12))
    }
}
