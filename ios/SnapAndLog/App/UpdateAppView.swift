import SnapLogCore
import SwiftUI

/// "Update the app": put up by an `app_too_old` answer to any request, over every other screen, until
/// the app is updated. The words are the server's own 403 (`MIN_APP_VERSION` in server/app.js;
/// docs/accounts-and-sign-in.md). Signing out stays possible, so the phone can be handed on.
struct UpdateAppView: View {
    @Environment(AppModel.self) private var model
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
                    Task { await model.signOut() }
                }
            }
        }
    }
}
