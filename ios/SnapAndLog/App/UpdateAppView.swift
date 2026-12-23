import SnapLogCore
import SwiftUI

/// "Update the app": put up by an `app_too_old` answer to any request, over every other screen, until
/// the app is updated. The words are the server's own 403 (`MIN_APP_VERSION` in server/app.js;
/// docs/accounts-and-sign-in.md). Signing out and deleting the account stay possible: the server lets an
/// app too old do both, so the phone can be handed on and nobody has to update to take their data off.
///
/// This screen is all a shipped version has once it is too old, and it cannot be changed by then. After a
/// launch the account is not known, as GET /api/me was refused; `DeleteAccountCard` then offers every way.
struct UpdateAppView: View {
    @Environment(AppModel.self) private var model
    /// What the busy screen says while the account is being deleted.
    @State private var busy: String?
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String

    var body: some View {
        Page {
            ScreenTitle("Update the app")
            Card {
                Text("This version of the app is too old. Update Snap and Log to keep using it.")
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let version, let minimum = model.minAppVersion {
                    Text(verbatim: "This is version \(version). The oldest the server takes is \(minimum).")
                        .font(.callout)
                        .foregroundStyle(Theme.muted)
                }
            }
            // Any phase but signed out holds a token, the launch's check included.
            if model.phase != .signedOut {
                WideButton("Sign out") {
                    guard busy == nil else { return }
                    Task { await model.signOut() }
                }
                // Set apart from what is above it, as in Settings.
                DeleteAccountCard(user: model.user, busy: $busy)
                    .padding(.top, 16)
            } else {
                // Sign-in, which says these elsewhere, cannot show: said here, so a deletion done and a
                // session found over do not look alike.
                Text(model.goodbye ?? "You are signed out on this phone.")
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
    }
}
