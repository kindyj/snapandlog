import AuthenticationServices
import SwiftUI

/// Apple's own Sign in with Apple button (`ASAuthorizationAppleIDButton`), as Apple's Human Interface
/// Guidelines ask: the system's button, with one of its three titles used everywhere in the app
/// ("Continue with Apple", which serves sign-in and sign-up alike), the white style on the dark look and the
/// black on the light, and never smaller than the app's other sign-in button. Its height is the Sign in
/// button's: 46 points, taller once larger text makes that button taller. Apple's button draws its title to
/// fit its height.
///
/// UIKit's button rather than SwiftUI's `SignInWithAppleButton`, so that tapping it only calls `action`,
/// which asks the server for a nonce before showing the sheet (`AppleSheet`).
struct AppleButton: View {
    @Environment(\.colorScheme) private var colorScheme
    private let action: () -> Void
    /// The height of a line of body text, as the Sign in button's text grows with larger text.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22

    init(action: @escaping () -> Void) {
        self.action = action
    }

    var body: some View {
        AppleButtonView(style: colorScheme == .light ? .black : .white, action: action)
            // Apple's button takes its style only when it is made.
            .id(colorScheme)
            .frame(maxWidth: .infinity)
            .frame(height: max(46, line))
    }
}

private struct AppleButtonView: UIViewRepresentable {
    let style: ASAuthorizationAppleIDButton.Style
    let action: () -> Void

    func makeUIView(context: Context) -> ASAuthorizationAppleIDButton {
        let button = ASAuthorizationAppleIDButton(authorizationButtonType: .continue, authorizationButtonStyle: style)
        // The corners of the app's buttons (`PrimaryButton`).
        button.cornerRadius = 12
        button.accessibilityIdentifier = "apple-sign-in"
        button.addTarget(context.coordinator, action: #selector(Coordinator.tapped), for: .touchUpInside)
        return button
    }

    func updateUIView(_ button: ASAuthorizationAppleIDButton, context: Context) {
        context.coordinator.action = action
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(action: action)
    }

    /// Whatever width and height it is offered: the frame above sets both.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ASAuthorizationAppleIDButton, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 280, height: proposal.height ?? 46)
    }

    final class Coordinator: NSObject {
        var action: () -> Void

        init(action: @escaping () -> Void) {
            self.action = action
        }

        @objc func tapped() {
            action()
        }
    }
}
