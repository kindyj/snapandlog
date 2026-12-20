import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Signing in and making an account: `viewAuth` in public/app.js, its sign-in and "Create a new account"
/// halves, with their words, and its "Forgot password?" (`ForgotPasswordView`), #31 A1. A name and a
/// password sign in. Making an account asks a name and a password of 8 or more characters, an optional
/// email address while the server can send email, the invite code unless sign-up is open, and the two
/// boxes, the consent in the server's own words and version (`/api/config`), never words kept in the
/// app. When the server has them on (`/api/config`'s `apple` and `google_app`), Apple and Google sign in
/// too, and make an account: an Apple or Google account nobody here has goes on to "Finish signing up"
/// (`AppleSignUpView`, `GoogleSignUpView`), #51 and #351.
///
/// What is typed is kept from one half to the other, as the page keeps it in `state`. What a failure
/// says is the server's own message: "Wrong name or password.", the throttle's 429 with its wait ("Too
/// many wrong tries for that name. Wait 4 seconds and try again.", "Too many tries. Wait 15 minutes."),
/// the busy 503, a refusal of the sign-up ("That name is taken.", "That invite code is not right."), an
/// Apple or Google sign-in it could not check, or "No connection to the server.". What Safari says before the
/// page sends anything (a password too short, an address that is not one) is said in its words under
/// that field, where Safari shows its bubble, and the field is scrolled to (`PasswordSignUpForm.hold`).
/// Closing Apple's sheet or Google's says nothing.
struct SignInView: View {
    /// Which of the page's `state.authMode` is shown.
    private nonisolated enum Mode: Equatable {
        case signIn, create, forgot
    }

    @Environment(AppModel.self) private var model
    @Environment(\.authorizationController) private var authorizationController
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var mode = Mode.signIn
    /// The name, the password, the address and the invite code as typed.
    @State private var form = PasswordSignUpForm()
    /// The two boxes and the consent shown beside them, from /api/config, kept from one half to the other
    /// as the page keeps `state.authBoxes`.
    @State private var boxes: ConsentForm?
    @State private var error: String?
    /// What Safari would say of a field, said under it until the next "Create account" or anything typed,
    /// as Safari's bubble goes once something is typed.
    @State private var held: PasswordSignUpForm.Hold?
    /// The field to scroll into view: one held back, the cursor perhaps already in it.
    @State private var scrollTarget: PasswordSignUpForm.Field?
    /// A failure of Sign in with Apple, said under its button.
    @State private var appleError: String?
    /// A failure of Sign in with Google, said under its button.
    @State private var googleError: String?
    /// What the busy screen says, while something is under way.
    @State private var busy: String?
    /// /api/config, once it has come: whether Apple's and Google's buttons show, and what making an
    /// account asks.
    @State private var config: Config?
    /// Why /api/config could not be had, shown only where it is needed: making an account.
    @State private var configError: String?
    @State private var loadingConfig = false
    /// The sign-up an Apple sign-in began, while "Finish signing up" is shown.
    @State private var signUp: AppleSignUpPending?
    /// The sign-up a Google sign-in began, while "Finish signing up" is shown.
    @State private var googleSignUp: GoogleSignUpPending?
    /// The given name Apple handed over, kept for a sign-up started again: Apple hands it over at the
    /// first authorization only.
    @State private var givenName: String?
    @FocusState private var focus: PasswordSignUpForm.Field?

    var body: some View {
        Group {
            if let signUp, let config {
                AppleSignUpView(pending: signUp, config: config) { message in
                    // Back here, to start again from Apple's button: with the reason when there is one.
                    self.signUp = nil
                    appleError = message
                }
            } else if let googleSignUp, let config {
                GoogleSignUpView(pending: googleSignUp, config: config) { message in
                    // Back here, to start again from Google's button: with the reason when there is one.
                    self.googleSignUp = nil
                    googleError = message
                }
            } else if mode == .forgot {
                ForgotPasswordView(apple: config?.apple == true, google: config?.googleApp == true) { show(.signIn) }
            } else {
                authPage
            }
        }
        .task { await loadConfig() }
        // Asked for again when the app comes back, if it could not be had before: a phone that had no
        // signal at launch then shows Apple's and Google's buttons once it has one.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, config == nil {
                Task { await loadConfig() }
            }
        }
    }

    private var creating: Bool { mode == .create }

    private var authPage: some View {
        ScrollViewReader { scroller in
            page
                .onChange(of: scrollTarget) { _, target in
                    guard let target else { return }
                    withAnimation { scroller.scrollTo(target, anchor: .center) }
                    scrollTarget = nil
                }
        }
        // Safari's bubble goes once something is typed.
        .onChange(of: form) { held = nil }
    }

    private var page: some View {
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
                if creating, config == nil {
                    configMissing
                } else {
                    fields
                }
            }
            providers
            LinkButton(creating ? "I already have an account" : "Create a new account") {
                show(creating ? .signIn : .create)
            }
            if !creating {
                LegalLinks()
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
    }

    @ViewBuilder private var fields: some View {
        LabelledField(label: "Name") {
            // The content types are what Password AutoFill reads, as the page's autocomplete attributes
            // are for a browser.
            TextField("Name", text: $form.name, prompt: Text(""))
                // What VoiceOver says, the visible label above being hidden from it.
                .accessibilityLabel("Name")
                .textContentType(.username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.next)
                .focused($focus, equals: .name)
                .onSubmit { focus = .password }
        }
        .id(PasswordSignUpForm.Field.name)
        if creating {
            Text(verbatim: SignUpName.note)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        LabelledField(label: passwordLabel) {
            SecureField("Password", text: $form.password, prompt: Text(""))
                .accessibilityLabel(passwordLabel)
                .textContentType(creating ? NewPassword.contentType : .password)
                .submitLabel(creating ? .next : .go)
                .focused($focus, equals: .password)
                .onSubmit {
                    if creating { focus = afterPassword } else { signIn() }
                }
        }
        .id(PasswordSignUpForm.Field.password)
        heldWords(.password)
        if creating, let config, let boxes {
            signUpFields(config, boxes)
        }
        if let shown = error ?? model.signInNote {
            ErrorLine(shown)
        }
        // Never disabled, as on the page: a dimmed button's words cannot be read.
        PrimaryButton(creating ? "Create account" : "Sign in") {
            if creating { create() } else { signIn() }
        }
        if !creating, config?.mail == true {
            LinkButton("Forgot password?") { show(.forgot) }
        }
    }

    private var passwordLabel: String { creating ? "Password (8 or more characters)" : "Password" }

    /// What making an account asks beyond a name and password, in the page's order.
    @ViewBuilder private func signUpFields(_ config: Config, _ boxes: ConsentForm) -> some View {
        if PasswordSignUpForm.asksForTheEmail(config) {
            LabelledField(label: "Email address (optional)") {
                TextField("Email address (optional)", text: email, prompt: Text(""))
                    .accessibilityLabel("Email address (optional)")
                    .accessibilityIdentifier("signup-email")
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(PasswordSignUpForm.asksForTheCode(config) ? .next : .done)
                    .focused($focus, equals: .email)
                    .onSubmit { focus = PasswordSignUpForm.asksForTheCode(config) ? .code : nil }
            }
            .id(PasswordSignUpForm.Field.email)
            heldWords(.email)
            Text(verbatim: PasswordSignUpForm.emailNote(config))
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        if PasswordSignUpForm.asksForTheCode(config) {
            LabelledField(label: "Invite code") {
                TextField("Invite code", text: $form.code, prompt: Text(""))
                    .accessibilityLabel("Invite code")
                    .accessibilityIdentifier("signup-code")
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($focus, equals: .code)
            }
            .id(PasswordSignUpForm.Field.code)
        }
        CheckBox("I am 18 or older.", isOn: adult, id: "signup-adult")
        CheckBox(boxes.wording.text, isOn: consent, id: "signup-consent")
        LegalLinks()
    }

    /// Safari's words for `field`, under it, while it is the one held back.
    @ViewBuilder private func heldWords(_ field: PasswordSignUpForm.Field) -> some View {
        if case .say(let words, field)? = held {
            ErrorLine(words)
        }
    }

    /// Making an account before /api/config has come: what it asks is not known yet.
    @ViewBuilder private var configMissing: some View {
        if let configError {
            ErrorLine(configError)
            WideButton("Try again") {
                Task { await loadConfig() }
            }
        } else {
            ProgressView()
                .tint(Theme.brand)
                .frame(maxWidth: .infinity, minHeight: 46)
        }
    }

    /// The other ways to sign in and make an account, under the form: Apple's button and Google's, each
    /// when the server has it on, each with its failure under it.
    @ViewBuilder private var providers: some View {
        let apple = config?.apple == true
        let google = config?.googleApp == true
        if apple || google {
            Text("or")
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity)
            if apple {
                AppleButton { continueWithApple() }
                if let appleError {
                    ErrorLine(appleError)
                }
            }
            if google {
                GoogleButton("Continue with Google", id: "google-sign-in") { continueWithGoogle() }
                if let googleError {
                    ErrorLine(googleError)
                }
            }
            if creating, let config,
               let note = PasswordSignUpForm.providersNote(askingForTheCode: PasswordSignUpForm.asksForTheCode(config), apple: apple, google: google) {
                // As the page says under Google's button: what the sign-up after it asks.
                Text(verbatim: note)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    /// The field after the password when making an account, as Return moves through the form.
    private var afterPassword: PasswordSignUpForm.Field? {
        guard let config else { return nil }
        if PasswordSignUpForm.asksForTheEmail(config) { return .email }
        return PasswordSignUpForm.asksForTheCode(config) ? .code : nil
    }

    /// The address as typed, kept to the page's `maxlength` (`EmailField.limited`).
    private var email: Binding<String> {
        Binding(get: { form.email }, set: { form.email = EmailField.limited($0) })
    }

    private var adult: Binding<Bool> {
        Binding(get: { boxes?.adult ?? false }, set: { boxes?.adult = $0 })
    }

    private var consent: Binding<Bool> {
        Binding(get: { boxes?.consent ?? false }, set: { boxes?.consent = $0 })
    }

    /// Signing in, making an account, or "Forgot password": what was said goes, as the page's
    /// `state.error = ""`, and what was typed stays.
    private func show(_ next: Mode) {
        mode = next
        error = nil
        held = nil
        appleError = nil
        googleError = nil
        model.clearSignInNote()
        focus = nil
        if next == .create, config == nil {
            Task { await loadConfig() }
        }
    }

    private func loadConfig() async {
        guard !loadingConfig else { return }
        loadingConfig = true
        configError = nil
        do {
            let fresh = try await model.api.config()
            config = fresh
            if boxes == nil {
                boxes = ConsentForm(wording: fresh.consent)
            }
        } catch {
            // Signing in shows no Apple or Google button and says nothing: a password needs no config.
            // Making an account says it, with "Try again".
            configError = APIError.message(for: error)
        }
        loadingConfig = false
    }

    private func signIn() {
        guard busy == nil else { return }
        // Both fields are `required` on the page: a browser sends nothing and puts the cursor in the
        // first empty one. So does this.
        if form.name.isEmpty {
            focus = .name
            return
        }
        if form.password.isEmpty {
            focus = .password
            return
        }
        busy = "Signing in…"
        error = nil
        appleError = nil
        googleError = nil
        focus = nil
        let name = form.name
        let password = form.password
        Task {
            do {
                try await model.signIn(name: name, password: password)
            } catch {
                self.error = APIError.message(for: error)
            }
            busy = nil
        }
    }

    /// "Create account": POST /api/register, as the page's submit in register mode. Made, the account is
    /// signed in, and Today says where the address's link went (`AppModel.signUp`).
    private func create() {
        guard busy == nil, let config, let boxes else { return }
        let askCode = PasswordSignUpForm.asksForTheCode(config)
        let withEmail = PasswordSignUpForm.asksForTheEmail(config)
        // As Safari holds the page's form back: an empty `required` field puts the cursor in it, and a
        // password too short or an address that is not one says so in Safari's words.
        // The server's last words stay, as the page's do while Safari holds its form back.
        let hold = form.hold(askingForTheCode: askCode, withEmail: withEmail)
        held = hold
        switch hold {
        case .empty(let field)?, .say(_, let field)?:
            focus = field
            scrollTarget = field
            return
        case nil:
            break
        }
        busy = "Signing in…"
        error = nil
        appleError = nil
        googleError = nil
        focus = nil
        let sent = form.body(boxes: boxes, askingForTheCode: askCode, withEmail: withEmail)
        Task {
            do {
                // Kept going should the person switch apps: tried again, an account already made would
                // only be refused as a name taken.
                try await withTimeInTheBackground("Create the account") {
                    try await model.signUp(sent)
                }
            } catch {
                switch PasswordSignUpRefusal.from(error) {
                case .show(let message):
                    self.error = message
                case .showAndCheckTheWording(let message):
                    // The server's sentence for a new wording says to reload the page, which the app has
                    // not got.
                    let check = await checkTheWording()
                    self.error = ConsentForm.afterConflict(message, check)
                case .nothing:
                    break
                }
            }
            busy = nil
        }
    }

    /// After a 409, which may say the consent's wording changed since it was shown: the config again, and
    /// if the wording is new, its words are shown and its box is unticked, to be read and ticked again.
    private func checkTheWording() async -> WordingCheck {
        guard let fresh = try? await model.api.config() else { return .failed }
        config = fresh
        return boxes?.show(fresh.consent) == true ? .changed : .unchanged
    }

    /// A nonce from the server, Apple's sheet with its claim, then the sign-in: an account here signs in;
    /// an Apple account nobody has goes on to "Finish signing up".
    private func continueWithApple() {
        guard busy == nil else { return }
        busy = "Waiting for Apple…"
        error = nil
        appleError = nil
        googleError = nil
        focus = nil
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

    /// A nonce from the server, Google's page with its claim, then the sign-in: an account here signs in;
    /// a Google account nobody has goes on to "Finish signing up".
    private func continueWithGoogle() {
        guard busy == nil else { return }
        busy = "Waiting for Google…"
        error = nil
        appleError = nil
        googleError = nil
        focus = nil
        Task {
            do {
                let nonce = try await model.api.googleNonce()
                let idToken = try await GoogleAuthorization.current.authorize(nonceClaim: nonce.claim, session: webAuthenticationSession)
                busy = "Signing in…"
                if let pending = try await model.signInWithGoogle(GoogleTokenBody(idToken: idToken, nonce: nonce.nonce)) {
                    googleSignUp = pending
                }
            } catch GoogleSignInError.cancelled {
                // Closing Google's sheet, or saying no on its page, is not an error.
            } catch GoogleSignInError.failed {
                googleError = GoogleSignInError.sentence
            } catch {
                googleError = APIError.message(for: error)
            }
            busy = nil
        }
    }
}
