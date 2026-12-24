import SnapLogCore
import SwiftUI

/// Settings: "Signed in somewhere else?" (A10 of #31), the card under Sign out in `viewSettings` in
/// public/app.js, with its words (`SignOutEverywhere`). "Sign out everywhere" ends every session of the
/// account, this phone's too (POST /api/logout/all, `AppModel.signOutEverywhere`). Unlike Sign out, it
/// waits for the answer, as the page does: without one, the other sessions may not have ended, so the
/// phone stays signed in and the card says why. The busy screen has no words while it waits, as the
/// page's `run("")` puts up none.
struct SignOutEverywhereCard: View {
    @Environment(AppModel.self) private var model
    /// What the busy screen over the tabs says: nothing, while the server is asked.
    @Binding private var busy: String?
    @State private var error: String?

    init(busy: Binding<String?>) {
        _busy = busy
    }

    var body: some View {
        Card {
            Text(SignOutEverywhere.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            WideButton(SignOutEverywhere.button) { signOutEverywhere() }
            Text(SignOutEverywhere.note)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let error {
                ErrorLine(error)
            }
        }
    }

    private func signOutEverywhere() {
        guard busy == nil else { return }
        error = nil
        busy = ""
        Task {
            do {
                try await withTimeInTheBackground("Sign out everywhere") {
                    try await model.signOutEverywhere()
                }
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            busy = nil
        }
    }
}
