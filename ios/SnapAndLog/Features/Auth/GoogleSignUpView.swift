import SnapLogCore
import SwiftUI

/// "Finish signing up", after a Sign in with Google that no account here has (#351): `viewSignup` in
/// public/app.js, with its words. A name, required as on the page and suggested from the first name
/// Google gave; the invite code unless sign-up is open; the 18-or-older box; and the consent to the
/// collection of health data in the server's own words and version (`/api/config`), never words kept in
/// the app. No password and no email address: Google vouches for the person, and its address is only
/// shown. It is `AppleSignUpView`'s screen, with Google's words and a required name.
///
/// Each refusal is the server's own sentence (`GoogleSignUpRefusal`). One that says the sign-up ran out
/// goes back to sign-in (`startAgain`), to start again from Google's button.
struct GoogleSignUpView: View {
    @Environment(AppModel.self) private var model
    private let pending: GoogleSignUpPending
    /// Back to sign-in: with the server's words when the sign-up ran out, nil when the person went back.
    private let startAgain: (String?) -> Void
    @State private var config: Config
    @State private var form: GoogleSignUpForm
    @State private var error: String?
    /// The empty field that holds the form back, its sentence said under it until the next "Create
    /// account" or anything typed.
    @State private var held: GoogleSignUpForm.Field?
    @State private var scrollTarget: GoogleSignUpForm.Field?
    @State private var busy = false
    @FocusState private var focus: GoogleSignUpForm.Field?

    init(pending: GoogleSignUpPending, config: Config, startAgain: @escaping (String?) -> Void) {
        self.pending = pending
        self.startAgain = startAgain
        _config = State(initialValue: config)
        _form = State(initialValue: GoogleSignUpForm(name: pending.name))
    }

    private var askCode: Bool { GoogleSignUpForm.asksForTheCode(config) }

    var body: some View {
        Page {
            ScreenTitle("Finish signing up")
            Card {
                Text(verbatim: GoogleSignUpForm.intro(email: pending.email))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                LabelledField(label: "Name (what the app calls you)") {
                    TextField("Name", text: name, prompt: Text(""))
                        .accessibilityLabel("Name (what the app calls you)")
                        .accessibilityIdentifier("signup-name")
                        .textContentType(.nickname)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(askCode ? .next : .done)
                        .focused($focus, equals: .name)
                        .onSubmit { focus = askCode ? .code : nil }
                }
                .id(GoogleSignUpForm.Field.name)
                heldWords(.name)
                if askCode {
                    LabelledField(label: "Invite code") {
                        TextField("Invite code", text: $form.code, prompt: Text(""))
                            .accessibilityLabel("Invite code")
                            .accessibilityIdentifier("signup-code")
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .focused($focus, equals: .code)
                    }
                    .id(GoogleSignUpForm.Field.code)
                    heldWords(.code)
                }
                CheckBox("I am 18 or older.", isOn: $form.adult, id: "signup-adult")
                CheckBox(config.consent.text, isOn: $form.consent, id: "signup-consent")
                LegalLinks()
                if let error {
                    ErrorLine(error)
                }
                PrimaryButton("Create account") { create() }
            }
            Text(verbatim: GoogleSignUpForm.existingAccount)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .padding(.top, 8)
            Button("Back to sign-in") { startAgain(nil) }
                .foregroundStyle(Theme.brand)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .modifier(ScrollsToHeld(target: $scrollTarget))
        .onChange(of: form) { held = nil }
        .overlay {
            if busy {
                BusyOverlay("Creating your account…")
            }
        }
    }

    @ViewBuilder private func heldWords(_ field: GoogleSignUpForm.Field) -> some View {
        if held == field {
            ErrorLine(GoogleSignUpForm.words(missing: field))
        }
    }

    /// The name as typed, kept to 30 as the page's `maxlength` keeps it (`AccountName.limited`).
    private var name: Binding<String> {
        Binding(get: { form.name }, set: { form.name = AccountName.limited($0) })
    }

    private func create() {
        guard !busy else { return }
        // Empty `required` fields: nothing is sent, and the first says so, the cursor in it, as in a
        // browser.
        held = form.missing(askingForTheCode: askCode)
        if let held {
            sayToVoiceOver(GoogleSignUpForm.words(missing: held))
            focus = held
            scrollTarget = held
            return
        }
        busy = true
        error = nil
        focus = nil
        let sent = form.body(signupToken: pending.signupToken, consentVersion: config.consent.version, askingForTheCode: askCode)
        Task {
            do {
                // Kept going should the person switch apps: tried again, a sign-up already made would
                // only be refused as run out.
                try await withTimeInTheBackground("Create the account") {
                    try await model.signUpWithGoogle(sent)
                }
            } catch {
                switch GoogleSignUpRefusal.from(error) {
                case .show(let message):
                    self.error = message
                case .showAndCheckTheWording(let message):
                    // The server's sentence for a new wording says to reload the page, which the app has
                    // not got.
                    let check = await checkTheWording()
                    self.error = ConsentForm.afterConflict(message, check)
                case .startAgain(let message):
                    startAgain(message)
                case .nothing:
                    break
                }
            }
            busy = false
        }
    }

    /// After a 409, which may say the consent's wording changed since it was shown: the config again, and
    /// if the wording is new, its words are shown and the box is unticked, to be read and ticked again.
    private func checkTheWording() async -> WordingCheck {
        guard let fresh = try? await model.api.config() else { return .failed }
        let changed = fresh.consent != config.consent
        if changed {
            form.consent = false
        }
        config = fresh
        return changed ? .changed : .unchanged
    }
}
