import SwiftUI
import UIKit

/// While `locked`, a swipe cannot take the person back from this screen: neither from the screen's
/// edge (`UINavigationController.interactivePopGestureRecognizer`) nor, since iOS 26, from anywhere in
/// its content (`interactiveContentPopGestureRecognizer`). Put it behind the screen:
/// `.background { SwipeBackLock(locked: ...) }`.
///
/// Why: SwiftUI's navigation stack has no way to ask before a swipe leaves a screen. A screen that must
/// ask (an unsaved estimate, edits not saved) or must not be left (while saving) hides the system's
/// Back, offers its own that asks, and turns the swipe off with this. Hiding the system's Back is not
/// enough on its own: Apple documents no link between it and either swipe (docs/ios.md, "Leaving a
/// screen with something to lose").
///
/// The swipes are the navigation stack's, shared by every screen in it, so they come back on when the
/// lock is lifted, when its screen goes, and when it is removed.
struct SwipeBackLock: UIViewControllerRepresentable {
    let locked: Bool

    func makeUIViewController(context: Context) -> SwipeBackLockController {
        SwipeBackLockController()
    }

    func updateUIViewController(_ controller: SwipeBackLockController, context: Context) {
        controller.locked = locked
    }

    static func dismantleUIViewController(_ controller: SwipeBackLockController, coordinator: ()) {
        controller.locked = false
    }
}

/// Sets the two swipes of the navigation controller its screen is in. It draws nothing and takes no touch.
final class SwipeBackLockController: UIViewController {
    var locked = false {
        didSet { apply() }
    }

    override func loadView() {
        view = UIView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
    }

    // Its navigation controller is known only once it is in the screen's hierarchy, so the lock is set
    // again as it joins it and as the screen appears.
    override func didMove(toParent parent: UIViewController?) {
        super.didMove(toParent: parent)
        apply()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        apply()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        setSwipes(on: true)
    }

    private func apply() {
        setSwipes(on: !locked)
    }

    private func setSwipes(on: Bool) {
        guard let navigation = navigationController else { return }
        navigation.interactivePopGestureRecognizer?.isEnabled = on
        navigation.interactiveContentPopGestureRecognizer?.isEnabled = on
    }
}
