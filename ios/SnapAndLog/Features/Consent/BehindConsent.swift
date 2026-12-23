import SwiftUI
import UIKit

extension View {
    /// Puts "Before you go on" in front of this view while the account has not agreed to the consent in
    /// force. `leave` names its button for not agreeing, and `action` is what the button does.
    func behindConsent(_ leave: String, action: @escaping () -> Void) -> some View {
        modifier(BehindConsent(leave: leave, action: action))
    }
}

/// "Before you go on" can come up at any moment, as the account is asked for again after an AI use. So it
/// stands in front of the view and never takes its place: a view that was open stays, out of sight and out
/// of reach, with all it holds (an estimate, a screen opened from it, a form being typed), and is there again
/// once the person agrees. A view not open yet waits, and asks the server for nothing until then.
private struct BehindConsent: ViewModifier {
    let leave: String
    let action: () -> Void
    @Environment(AppModel.self) private var model
    /// The view has been shown.
    @State private var opened = false

    func body(content: Content) -> some View {
        let asks = model.needsConsent
        ZStack {
            if opened || !asks {
                content
                    // Not `disabled`: a sheet takes that from the view it is over, and its own consent could
                    // then not be agreed to.
                    .opacity(asks ? 0 : 1)
                    .accessibilityHidden(asks)
                    .background { HiddenStacks(hidden: asks) }
                    .onAppear { opened = true }
            }
            if asks {
                ConsentNeededView(leave: leave, action: action)
            }
        }
        // The keyboard would stay up over the boxes.
        .onChange(of: asks) { _, asks in
            guard asks else { return }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
    }
}

/// Takes the navigation stacks beside it from VoiceOver while `hidden`. `accessibilityHidden` does not reach
/// into a `NavigationStack` (seen on the iOS 26 simulator: "Save meal" was still there to press).
private struct HiddenStacks: UIViewControllerRepresentable {
    let hidden: Bool

    func makeUIViewController(context: Context) -> UIViewController {
        let controller = UIViewController()
        controller.view.isUserInteractionEnabled = false
        controller.view.backgroundColor = .clear
        return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        func hide(in parent: UIViewController) {
            for child in parent.children {
                if child is UINavigationController {
                    child.view.accessibilityElementsHidden = hidden
                } else {
                    hide(in: child)
                }
            }
        }
        if let parent = controller.parent { hide(in: parent) }
    }
}
