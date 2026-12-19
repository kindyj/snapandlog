import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Settings: "Signing in" (`signInCard` in public/app.js, with its words, `SigningIn`), #351. The ways
/// into the account, the Apple account linked, the Google account linked with Unlink when the server says
/// it can be unlinked (`User.canUnlinkGoogle`), or "Link a Google account": a nonce bound to this session,
/// Google's page, then POST /api/me/google. Unlink is DELETE /api/me/google. Each answer is the account as
/// it is now, kept by `AppModel.update`.
///
/// It sends nothing when it appears, as Settings does: whether the server has Sign in with Google on for
/// the app is learnt when Link is pressed (a 404, `SigningIn.notOnHere`).
struct SigningInCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let user: User
    /// What the busy screen over Settings says, while Google is linked or unlinked.
    @Binding private var busy: String?
    @State private var error: String?
    @State private var done: String?

    init(user: User, busy: Binding<String?>) {
        self.user = user
        _busy = busy
    }

    var body: some View {
        Card {
            Text(SigningIn.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            Text(verbatim: SigningIn.ways(user))
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let apple = SigningIn.appleLine(user) {
                Text(verbatim: apple)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let google = SigningIn.googleLine(user) {
                Text(verbatim: google)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("google-linked")
                if user.canUnlinkGoogle {
                    WideButton(SigningIn.unlink) { unlink() }
                }
            } else {
                GoogleButton(SigningIn.link, id: "google-link") { link() }
            }
            if let note = SigningIn.unlinkNote(user) {
                Text(verbatim: note)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let error {
                ErrorLine(error)
            }
            if let done {
                Text(verbatim: done)
                    .foregroundStyle(Theme.brand)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func link() {
        guard busy == nil else { return }
        busy = "Waiting for Google…"
        error = nil
        done = nil
        Task {
            do {
                let nonce = try await model.api.googleLinkNonce()
                let idToken = try await GoogleAuthorization.current.authorize(nonceClaim: nonce.claim, session: webAuthenticationSession)
                busy = "Linking…"
                let linked = try await model.api.linkGoogle(GoogleTokenBody(idToken: idToken, nonce: nonce.nonce))
                model.update(linked)
                done = SigningIn.linked
            } catch GoogleSignInError.cancelled {
                // Closing Google's sheet, or saying no on its page, is not an error, and nothing was linked.
            } catch GoogleSignInError.failed {
                error = GoogleSignInError.sentence
            } catch {
                await refused(error)
            }
            busy = nil
        }
    }

    private func unlink() {
        guard busy == nil else { return }
        busy = "Unlinking…"
        error = nil
        done = nil
        Task {
            do {
                let unlinked = try await model.api.unlinkGoogle()
                model.update(unlinked)
                done = SigningIn.unlinked
            } catch {
                await refused(error)
            }
            busy = nil
        }
    }

    private func refused(_ failure: any Error) async {
        switch SigningIn.refusal(for: failure) {
        case .show(let message):
            error = message
        case .showAndCheckTheAccount(let message):
            // The account is not as the app last saw it: asked for again, the card shows what is linked now.
            error = message
            try? await model.refreshUser()
        case .nothing:
            break
        }
    }
}
