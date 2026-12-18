import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Signing in: with a name and password, the sign-in half of `viewAuth` in public/app.js, with its
/// words; and, when the server has it on (`/api/config`'s `apple`), with Apple (issue #51), which also
/// makes an account: an Apple account nobody here has goes on to "Finish signing up"
/// (`AppleSignUpView`). Creating an account with a password, Google and "Forgot password?" are on the
/// website only (#31).
///
/// What a failure says is the server's own message: "Wrong name or password.", the throttle's 429 with
/// its wait ("Too many wrong tries for that name. Wait 4 seconds and try again.", "Too many tries. Wait
/// 15 minutes."), the busy 503, an Apple sign-in it could not check, or "No connection to the server.".
/// Closing Apple's sheet says nothing.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.authorizationController) private var authorizationController
    @Environment(\.scenePhase) private var scenePhase
    @State private var name = ""
    @State private var password = ""
    @State private var error: String?
    /// A failure of Sign in with Apple, said under its button.
    @State private var appleError: String?
    /// What the busy screen says, while something is under way.
    @State private var busy: String?
    /// /api/config, once it has come: whether Apple's button shows, and what sign-up asks.
    @State private var config: Config?
    @State private var loadingConfig = false
    /// The sign-up an Apple sign-in began, while "Finish signing up" is shown.
    @State private var signUp: AppleSignUpPending?
    /// The given name Apple handed over, kept for a sign-up started again: Apple hands it over at the
    /// first authorization only.
    @State private var givenName: String?
    @FocusState private var nameFocused: Bool
    @FocusState private var passwordFocused: Bool

    var body: some View {
        Group {
            if let signUp, let config {
                AppleSignUpView(pending: signUp, config: config) { message in
                    // Back here, to start again from Apple's button: with the reason when there is one.
                    self.signUp = nil
                    appleError = message
                }
            } else {
                signInPage
            }
        }
        .task { await loadConfig() }
        // Asked for again when the app comes back, if it could not be had before: a phone that had no
        // signal at launch then shows Apple's button once it has one.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, config == nil {
                Task { await loadConfig() }
            }
        }
    }

    private var signInPage: some View {
        Page {
            ScreenTitle("Snap and Log")
            if let goodbye = model.goodbye {
                Card {
                    Text(goodbye)
                        .foregroundStyle(Theme.brand)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Card {
                LabelledField(label: "Name") {
                    // The content types are what Password AutoFill reads, as the page's autocomplete
                    // attributes are for a browser.
                    TextField("Name", text: $name, prompt: Text(""))
                        // What VoiceOver says, the visible label above being hidden from it.
                        .accessibilityLabel("Name")
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .focused($nameFocused)
                        .onSubmit { passwordFocused = true }
                }
                LabelledField(label: "Password") {
                    SecureField("Password", text: $password, prompt: Text(""))
                        .accessibilityLabel("Password")
                        .textContentType(.password)
                        .submitLabel(.go)
                        .focused($passwordFocused)
                        .onSubmit { signIn() }
                }
                if let shown = error ?? model.signInNote {
                    ErrorLine(shown)
                }
                // Never disabled, as on the page: a dimmed button's words cannot be read.
                PrimaryButton("Sign in") { signIn() }
            }
            if config?.apple == true {
                Text("or")
                    .font(.callout)
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity)
                AppleButton { continueWithApple() }
                if let appleError {
                    ErrorLine(appleError)
                }
            }
            Text(noAccountYet)
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            LegalLinks()
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
    }

    /// A LocalizedStringKey, so its link is read as Markdown.
    private var noAccountYet: LocalizedStringKey {
        config?.apple == true
            ? "No account yet? Continue with Apple to make one here, or create one at [snapandlog.com](https://snapandlog.com)."
            : "No account yet? Create one at [snapandlog.com](https://snapandlog.com), then sign in here."
    }

    private func loadConfig() async {
        guard !loadingConfig else { return }
        loadingConfig = true
        // A failure shows no Apple button and says nothing: signing in with a password needs no config.
        if let fresh = try? await model.api.config() {
            config = fresh
        }
        loadingConfig = false
    }

    private func signIn() {
        guard busy == nil else { return }
        // Both fields are `required` on the page: a browser sends nothing and puts the cursor in the
        // first empty one. So does this.
        if name.isEmpty {
            nameFocused = true
            return
        }
        if password.isEmpty {
            passwordFocused = true
            return
        }
        busy = "Signing in…"
        error = nil
        appleError = nil
        nameFocused = false
        passwordFocused = false
        Task {
            do {
                try await model.signIn(name: name, password: password)
            } catch {
                self.error = APIError.message(for: error)
            }
            busy = nil
        }
    }

    /// A nonce from the server, Apple's sheet with its claim, then the sign-in: an account here signs in;
    /// an Apple account nobody has goes on to "Finish signing up".
    private func continueWithApple() {
        guard busy == nil else { return }
        busy = "Waiting for Apple…"
        error = nil
        appleError = nil
        nameFocused = false
        passwordFocused = false
        Task {
            do {
                let nonce = try await model.api.appleNonce()
                let credential = try await AppleAuthorization.current.authorize(
                    nonceClaim: nonce.claim, controller: authorizationController
                )
                if let given = AppleName.suggestion(givenName: credential.givenName) {
                    givenName = given
                }
                busy = "Signing in…"
                let sent = AppleSignInBody(identityToken: credential.identityToken, nonce: nonce.nonce, name: givenName)
                if let pending = try await model.signInWithApple(sent) {
                    signUp = pending
                }
            } catch AppleSheetError.cancelled {
                // Closing Apple's sheet is not an error.
            } catch AppleSheetError.failed {
                appleError = AppleSheetError.sentence
            } catch {
                appleError = APIError.message(for: error)
            }
            busy = nil
        }
    }
}
