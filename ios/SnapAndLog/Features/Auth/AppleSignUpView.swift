import SnapLogCore
import SwiftUI

/// "Finish signing up", after a Sign in with Apple that no account here has (issue #51): `viewSignup` in
/// public/app.js, which Google's sign-up shows, with its words. A name, suggested from the name Apple
/// gave, which may be left empty for the server to make one up (#336); the invite code unless sign-up is
/// open; the 18-or-older box; and the consent to the collection
/// of health data in the server's own words and version (`/api/config`), never words kept in the app.
/// No password and no email address: Apple vouches for the person, and its address is only shown.
///
/// Each refusal is the server's own sentence (`AppleSignUpRefusal`). One that says the sign-up ran out
/// goes back to sign-in (`startAgain`), to start again from Apple's button.
struct AppleSignUpView: View {
    @Environment(AppModel.self) private var model
    private let pending: AppleSignUpPending
    /// Back to sign-in: with the server's words when the sign-up ran out, nil when the person went back.
    private let startAgain: (String?) -> Void
    @State private var config: Config
    @State private var form: AppleSignUpForm
    @State private var error: String?
    /// The empty field that holds the form back, its sentence said under it until the next "Create
    /// account" or anything typed.
    @State private var held: AppleSignUpForm.Field?
    @State private var scrollTarget: AppleSignUpForm.Field?
    @State private var busy = false
    @FocusState private var focus: AppleSignUpForm.Field?

    init(pending: AppleSignUpPending, config: Config, startAgain: @escaping (String?) -> Void) {
        self.pending = pending
        self.startAgain = startAgain
        _config = State(initialValue: config)
        _form = State(initialValue: AppleSignUpForm(name: pending.name))
    }

    private var askCode: Bool { AppleSignUpForm.asksForTheCode(config) }

    var body: some View {
        Page {
            ScreenTitle("Finish signing up")
            Card {
                Text(verbatim: pending.email.isEmpty
                    ? "You are signing up with your Apple account. A few more things and you are in."
                    : "You are signing up with your Apple account (\(pending.email)). A few more things and you are in.")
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
                Text(verbatim: Self.nameOptional)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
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
                    .id(AppleSignUpForm.Field.code)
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
            // An Apple account is not linked to an account made with a password, so signing up here
            // would leave that account's meals behind.
            Text(verbatim: Self.existingAccount)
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

    @ViewBuilder private func heldWords(_ field: AppleSignUpForm.Field) -> some View {
        if held == field {
            ErrorLine(AppleSignUpForm.words(missing: field))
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
            sayToVoiceOver(AppleSignUpForm.words(missing: held))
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
                    try await model.signUpWithApple(sent)
                }
            } catch {
                switch AppleSignUpRefusal.from(error) {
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

    /// Under the name (#336): the server makes one up for a name left empty (`madeUpName`).
    static let nameOptional = "You can leave the name empty: the app then makes one up, which you can change in Settings."

    /// Under the form, above "Back to sign-in".
    private static let existingAccount = "Already have an account with a password? This makes a new, empty account: go back and sign in with your name and password instead."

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
