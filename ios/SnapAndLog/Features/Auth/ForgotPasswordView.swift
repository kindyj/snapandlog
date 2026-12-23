import SnapLogCore
import SwiftUI

/// "Forgot password" (#31, A1): `viewForgot` in public/app.js, with its words. An email address, and
/// "Email me a link", which asks POST /api/password/forgot to email a link to choose a new password; the
/// link opens the website, where the new password is chosen. The answer is the same whether or not the
/// address is on an account, so the screen says what happens if it is.
///
/// Shown from sign-in's "Forgot password?", only while the server can send email (`Config.mail`). What
/// is typed goes with the screen, as the page empties `state.forgot` on "Back to sign-in".
struct ForgotPasswordView: View {
    @Environment(AppModel.self) private var model
    /// Sign in with Apple is on (`Config.apple`): the line under the form names it.
    private let apple: Bool
    /// Sign in with Google is on for the app (`Config.googleApp`): the line under the form says to use it
    /// here, not on the website.
    private let google: Bool
    private let back: () -> Void
    @State private var email = ""
    /// The address the link was asked for, once the server has taken the ask.
    @State private var sent: String?
    @State private var error: String?
    /// "Type your email address.", under the field, until the next press or anything typed.
    @State private var held: Held<PasswordSignUpForm.Field>?
    @State private var busy = false
    @FocusState private var focused: Bool

    init(apple: Bool, google: Bool, back: @escaping () -> Void) {
        self.apple = apple
        self.google = google
        self.back = back
    }

    var body: some View {
        Page {
            ScreenTitle(ForgotPassword.title)
            if let sent {
                Card {
                    Text(verbatim: ForgotPassword.sent(to: sent))
                        .foregroundStyle(Theme.brand)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("forgot-sent")
                }
            } else {
                Card {
                    Text(verbatim: ForgotPassword.intro)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    LabelledField(label: "Email address") {
                        TextField("Email address", text: address, prompt: Text(""))
                            .accessibilityLabel("Email address")
                            .accessibilityIdentifier("forgot-email")
                            .textContentType(.emailAddress)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.send)
                            .focused($focused)
                            .onSubmit { ask() }
                    }
                    HeldLine(held, at: .email)
                    if let error {
                        ErrorLine(error)
                    }
                    PrimaryButton("Email me a link") { ask() }
                }
            }
            Text(verbatim: ForgotPassword.noPassword(apple: apple, google: google))
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            LinkButton("Back to sign-in") { back() }
        }
        .onChange(of: email) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        .overlay {
            if busy {
                BusyOverlay("Sending…")
            }
        }
    }

    /// The address as typed, kept to the page's `maxlength` (`EmailField.limited`).
    private var address: Binding<String> {
        Binding(get: { email }, set: { email = EmailField.limited($0) })
    }

    private func ask() {
        guard !busy else { return }
        // As Safari holds the page's form back: nothing typed is said under the field, what is not an
        // address is said in Safari's words, and the cursor goes to the field.
        held = nil
        switch ForgotPassword.hold(email) {
        case .empty?:
            held = Held(.email, MissingField.email)
            focused = true
            return
        case .say(let words, _)?:
            error = words
            focused = true
            return
        case nil:
            break
        }
        busy = true
        error = nil
        focused = false
        let body = ForgotPassword.body(email)
        Task {
            do {
                try await model.api.forgotPassword(body)
                sent = body.email
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            busy = false
        }
    }
}
