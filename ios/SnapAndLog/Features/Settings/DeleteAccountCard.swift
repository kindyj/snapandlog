import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Settings' last card: deleting the account (`deleteAccountCard` in public/app.js, with its words), as
/// App Review asks of an app where an account can be made (guideline 5.1.1(v)). The account confirms it
/// is its owner the way the server takes for it (`AccountDeletion.way`):
///
/// - With Apple and no password: "Delete my account…" asks first, in an alert that says everything goes
///   and cannot be undone; then Apple's sheet, and POST /api/me/delete/apple with its identity token
///   and a nonce asked for just before (issue #51).
/// - With Google and no password (and no Apple): the same question, then Google's page, and POST
///   /api/me/delete/google with its ID token and a nonce asked for just before (#351).
/// - With a password: "Delete my account…" opens the website's second step in the card, the password
///   and "Delete everything for good", which sends DELETE /api/me.
/// - An admin: not here, as on the website.
///
/// Once deleted, `AppModel.deleteAccount` forgets the token and everything held of the account, its
/// photos on disk too, and sign-in says the account was deleted.
struct DeleteAccountCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.authorizationController) private var authorizationController
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let user: User
    /// What the busy screen over Settings says, while a deletion is under way.
    @Binding private var busy: String?
    @State private var confirming = false
    @State private var askingPassword = false
    @State private var password = ""
    @State private var error: String?
    @FocusState private var passwordFocused: Bool

    init(user: User, busy: Binding<String?>) {
        self.user = user
        _busy = busy
    }

    var body: some View {
        Card {
            Text("Delete my account")
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            Text("This deletes your account and everything in it: your meals and their photos, your weigh-ins, your goal and sizes, and the barcode numbers you saved. It cannot be undone.")
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("Backup copies of the database still hold it for up to about 120 days. Then it is gone from those too.")
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            switch AccountDeletion.way(for: user) {
            case .admin:
                Text("An admin account cannot be deleted here.")
                    .foregroundStyle(Theme.ink)
            case .apple, .google:
                errorLine
                DangerButton("Delete my account…") {
                    guard busy == nil else { return }
                    error = nil
                    confirming = true
                }
            case .password:
                if askingPassword {
                    LabelledField(label: "Your password, to confirm") {
                        SecureField("Your password, to confirm", text: $password, prompt: Text(""))
                            .accessibilityLabel("Your password, to confirm")
                            .accessibilityIdentifier("delete-password")
                            .textContentType(.password)
                            .submitLabel(.go)
                            .focused($passwordFocused)
                            .onSubmit { deleteWithPassword() }
                    }
                    errorLine
                    DangerButton("Delete everything for good") { deleteWithPassword() }
                    WideButton("Keep my account") {
                        askingPassword = false
                        password = ""
                        error = nil
                    }
                } else {
                    errorLine
                    DangerButton("Delete my account…") {
                        error = nil
                        askingPassword = true
                    }
                }
            }
        }
        // An alert, not a confirmation dialog: on iOS 26 that is a popover whose only way out is a tap
        // outside it, and this question should say plainly what each choice does.
        .alert("Delete your account?", isPresented: $confirming) {
            Button("Delete", role: .destructive) {
                if google { deleteWithGoogle() } else { deleteWithApple() }
            }
            Button("Keep my account", role: .cancel) {}
        } message: {
            Text(verbatim: "Everything in it is deleted: your meals and their photos, your weigh-ins, your goal and sizes, and the barcode numbers you saved. It cannot be undone. \(google ? "Google" : "Apple") then asks you to confirm it is you.")
        }
    }

    /// The account confirms with Google, not Apple.
    private var google: Bool { AccountDeletion.way(for: user) == .google }

    @ViewBuilder
    private var errorLine: some View {
        if let error {
            ErrorLine(error)
        }
    }

    private func deleteWithApple() {
        guard busy == nil else { return }
        busy = "Waiting for Apple…"
        error = nil
        Task {
            do {
                let nonce = try await model.api.deletionNonce()
                let credential = try await AppleAuthorization.current.authorize(
                    nonceClaim: nonce.claim, controller: authorizationController
                )
                busy = "Deleting your account…"
                let request = try APIRequest.post(
                    "/api/me/delete/apple", json: AppleDeleteBody(identityToken: credential.identityToken, nonce: nonce.nonce)
                )
                try await withTimeInTheBackground("Delete the account") {
                    try await model.deleteAccount(request)
                }
            } catch AppleSheetError.cancelled {
                // Closing Apple's sheet is not an error, and nothing was deleted.
            } catch AppleSheetError.failed {
                error = AppleSheetError.sentence
            } catch {
                await refused(error)
            }
            busy = nil
        }
    }

    private func deleteWithGoogle() {
        guard busy == nil else { return }
        busy = "Waiting for Google…"
        error = nil
        Task {
            do {
                let nonce = try await model.api.googleDeletionNonce()
                let idToken = try await GoogleAuthorization.current.authorize(nonceClaim: nonce.claim, session: webAuthenticationSession)
                busy = "Deleting your account…"
                let request = try APIRequest.post("/api/me/delete/google", json: GoogleTokenBody(idToken: idToken, nonce: nonce.nonce))
                try await withTimeInTheBackground("Delete the account") {
                    try await model.deleteAccount(request)
                }
            } catch GoogleSignInError.cancelled {
                // Closing Google's sheet, or saying no on its page, is not an error, and nothing was deleted.
            } catch GoogleSignInError.failed {
                error = GoogleSignInError.sentence
            } catch {
                await refused(error)
            }
            busy = nil
        }
    }

    private func deleteWithPassword() {
        guard busy == nil else { return }
        // `required` on the page: nothing is sent, and the cursor goes to it.
        if password.isEmpty {
            passwordFocused = true
            return
        }
        busy = "Deleting your account…"
        error = nil
        passwordFocused = false
        let typed = password
        Task {
            do {
                let request = try APIRequest.delete("/api/me", json: PasswordBody(password: typed))
                try await withTimeInTheBackground("Delete the account") {
                    try await model.deleteAccount(request)
                }
            } catch {
                await refused(error)
            }
            busy = nil
        }
    }

    private func refused(_ failure: any Error) async {
        switch AccountDeletion.refusal(for: failure) {
        case .show(let message):
            error = message
        case .showAndCheckTheAccount(let message):
            // The account is not as the app last saw it: asked for again, the card offers the way the
            // server takes now.
            error = message
            askingPassword = false
            password = ""
            try? await model.refreshUser()
        case .nothing:
            break
        }
    }
}
