import SwiftUI

/// A Sign in with Google button, as Google's branding guidelines ask
/// (developers.google.com/identity/branding-guidelines), and as the website's `googleButton` draws it:
/// the light theme (fill #FFFFFF, a 1-point inside stroke #747775, text #1F1F1F), Google's standard-colour
/// "G" unchanged (`GoogleG` in the asset catalog, the website's public/google-g.svg), 12 points between it
/// and the words, and no smaller than Apple's button beside it: the Sign in button's height, 46 points,
/// taller once larger text makes that taller. The words are one of Google's: "Continue with Google",
/// which serves sign-in and sign-up alike, as Apple's button beside it does; Settings' "Link a Google
/// account" is the website's. Google's font, Google Sans, is not in iOS, so the system's is used.
struct GoogleButton: View {
    private let title: String
    private let id: String
    private let action: () -> Void
    /// The height of a line of body text, as the Sign in button's text grows with larger text.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22
    @ScaledMetric(relativeTo: .body) private var logo: CGFloat = 20

    init(_ title: String, id: String, action: @escaping () -> Void) {
        self.title = title
        self.id = id
        self.action = action
    }

    private static let fill = Color(.sRGB, red: 1, green: 1, blue: 1)
    private static let stroke = Color(.sRGB, red: 0x74 / 255, green: 0x77 / 255, blue: 0x75 / 255)
    private static let text = Color(.sRGB, red: 0x1F / 255, green: 0x1F / 255, blue: 0x1F / 255)

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image("GoogleG")
                    .resizable()
                    .scaledToFit()
                    .frame(width: logo, height: logo)
                    .accessibilityHidden(true)
                // One line, made smaller to fit as Apple's button fits its title, so the two buttons
                // stay the same height at every text size.
                Text(title)
                    .fontWeight(.medium)
                    .foregroundStyle(Self.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity)
            .frame(height: max(46, line))
            .background(Self.fill, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Self.stroke, lineWidth: 1) }
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}
