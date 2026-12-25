import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Settings' last card, and the last on "Update the app": deleting the account (`deleteAccountCard` in
/// public/app.js, with its words), as App Review asks of an app where an account can be made (guideline
/// 5.1.1(v)). The account confirms it is its owner the way the server takes for it (`AccountDeletion.way`):
///
/// - With Apple and no password: "Delete my account…" asks first, in an alert that says everything goes
///   and cannot be undone; then Apple's sheet, and POST /api/me/delete/apple with its identity token,
///   its authorization code (with which the server tells Apple) and a nonce asked for just before (issue #51).
/// - With Google and no password (and no Apple): the same question, then Google's page, and POST
///   /api/me/delete/google with its ID token and a nonce asked for just before (#351).
/// - With a password: "Delete my account…" opens the website's second step in the card, the password
///   and "Delete everything for good", which sends DELETE /api/me.
/// - An admin: not here, as on the website.
/// - An account the app cannot ask about (`user` is nil, on "Update the app"): a button for each way, each
///   leading to the same steps (`AccountDeletion.ways`).
///
/// Once deleted, `AppModel.deleteAccount` forgets the token and everything held of the account, its
/// photos on disk too, and sign-in, or "Update the app", says the account was deleted.
struct DeleteAccountCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.authorizationController) private var authorizationController
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    private let user: User?
    /// What the busy screen over the page says, while a deletion is under way.
    @Binding private var busy: String?
    @State private var confirming = false
    /// Whose sign-in the question is about: Google's, or Apple's.
    @State private var google = false
    /// The server said the account is not as the app last saw it, and an app too old cannot ask how it is
    /// now: every way is offered.
    @State private var outOfDate = false
    @State private var askingPassword = false
    @State private var password = ""
    @State private var error: String?
    /// "Type your password.", under the field, until the next press or anything typed.
    @State private var held: Held<Missing>?
    @FocusState private var passwordFocused: Bool

    private nonisolated enum Missing: Hashable {
        case password
    }

    init(user: User?, busy: Binding<String?>) {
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
            if ways == [.admin] {
                Text("An admin account cannot be deleted here.")
                    .foregroundStyle(Theme.ink)
            } else if askingPassword, ways.contains(.password) {
                LabelledField(label: "Your password, to confirm") {
                    SecureField("Your password, to confirm", text: $password, prompt: Text(""))
                        .accessibilityLabel("Your password, to confirm")
                        .accessibilityIdentifier("delete-password")
                        .textContentType(.password)
                        .submitLabel(.go)
                        .focused($passwordFocused)
                        .onSubmit { deleteWithPassword() }
                }
                HeldLine(held, at: .password)
                errorLine
                DangerButton("Delete everything for good") { deleteWithPassword() }
                WideButton("Keep my account") {
                    askingPassword = false
                    password = ""
                    error = nil
                    held = nil
                }
            } else {
                if ways.count > 1 {
                    Text(AccountDeletion.chooseAWay)
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                errorLine
                ForEach(ways, id: \.self) { way in
                    DangerButton(ways.count > 1 ? AccountDeletion.choice(way) : "Delete my account…") { ask(way) }
                }
            }
        }
        .onChange(of: password) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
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

    private var ways: [AccountDeletion.Way] { AccountDeletion.ways(for: outOfDate ? nil : user) }

    /// The step before anything is sent: the password's in the card, or the question before Apple's sheet
    /// or Google's page.
    private func ask(_ way: AccountDeletion.Way) {
        guard busy == nil else { return }
        error = nil
        if way == .password {
            askingPassword = true
        } else {
            google = way == .google
            confirming = true
        }
    }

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
                    "/api/me/delete/apple", json: AppleDeleteBody(
                        identityToken: credential.identityToken, nonce: nonce.nonce, authorizationCode: credential.authorizationCode
                    )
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
        // `required` on the page: nothing is sent, it is said, and the cursor goes to it.
        held = nil
        if password.isEmpty {
            held = Held(.password, MissingField.yourPassword)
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
            // server takes now. An app too old is refused the account, so it offers every way.
            error = message
            askingPassword = false
            password = ""
            if !model.updateNeeded { await model.refreshUser() }
            if model.updateNeeded { outOfDate = true }
        case .nothing:
            break
        }
    }
}
