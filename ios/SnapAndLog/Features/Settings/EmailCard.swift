import Observation
import SnapLogCore
import SwiftUI

/// What the email address card asks for when Settings is selected, or the app comes back to the front
/// with Settings shown. Held by `SettingsView`, as `AIUseLoader` is, so each is asked once for a
/// selection, however often the card is made.
@Observable
final class EmailCardLoader {
    /// GET /api/config, or nil while it has not answered or was not needed (`EmailAddressCard.needsConfig`).
    private(set) var config: Config?

    func loadConfig(_ model: AppModel) {
        guard let user = model.user, EmailAddressCard.needsConfig(user) else { return }
        Task {
            // A config that does not answer is asked for again at the next selection of the tab.
            if let fresh = try? await model.api.config() { config = fresh }
        }
    }

    /// The link in the email opens the website, which confirms the address there and tells the app
    /// nothing. So while an address waits for it, the account is asked for again (GET /api/me), as the
    /// website's page does once the link's Confirm is pressed.
    func checkConfirmation(_ model: AppModel) {
        guard let asked = model.user, EmailAddressCard.waitsForConfirmation(asked) else { return }
        Task {
            // Kept only if nothing changed the account meanwhile: an answer from before a change to the
            // address must not put the old one back.
            guard let fresh = try? await model.api.me(), model.user == asked else { return }
            model.update(fresh)
        }
    }
}

/// Settings: "Email address" (`emailCard` in public/app.js, with its words, `EmailAddressCard`), for an
/// account with a password: the address and whether it is confirmed, "Send the link again" while it is
/// not, and adding, changing or removing it, which takes the password. A change or a removal answers
/// with the account as it is now, kept by `AppModel.update`. Each refusal is the server's own sentence
/// (`EmailAddressRefusal`), with what was typed kept.
struct EmailCard: View {
    @Environment(AppModel.self) private var model
    private let user: User
    private let loader: EmailCardLoader
    /// What the busy screen over Settings says, while a request is out.
    @Binding private var busy: String?
    @State private var form = EmailAddressForm()
    /// "Enter an email address", under the field.
    @State private var notAnAddress = false
    @State private var error: String?
    @State private var done: String?
    @FocusState private var focus: EmailAddressForm.Field?

    init(user: User, loader: EmailCardLoader, busy: Binding<String?>) {
        self.user = user
        self.loader = loader
        _busy = busy
    }

    private var mail: Bool? { loader.config?.mail }

    var body: some View {
        if EmailAddressCard.shown(user, mail: mail) {
            Card {
                Text(EmailAddressCard.title)
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.ink)
                Text(verbatim: EmailAddressCard.status(user))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("email-status")
                if let warning = EmailAddressCard.warning(user, config: loader.config) {
                    muted(warning)
                }
                if EmailAddressCard.offersResend(user, mail: mail) {
                    WideButton(EmailAddressCard.resend) { resend() }
                }
                if mail == false {
                    muted(EmailAddressCard.mailOff)
                } else {
                    fields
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
            // "A link is on its way" is said no longer once the address is confirmed. The app learns that
            // with the card still on the screen; the page starts its card again before it shows it.
            .onChange(of: user.email?.confirmed) { _, confirmed in
                if confirmed == true { done = nil }
            }
        }
    }

    @ViewBuilder private var fields: some View {
        let label = EmailAddressCard.fieldLabel(user)
        LabelledField(label: label) {
            TextField(label, text: email, prompt: Text(""))
                .accessibilityLabel(label)
                .accessibilityIdentifier("email-address")
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.next)
                .focused($focus, equals: .email)
                .onSubmit { focus = .password }
        }
        if notAnAddress {
            ErrorLine(EmailField.notAnAddress)
        }
        LabelledField(label: EmailAddressCard.password) {
            SecureField(EmailAddressCard.password, text: $form.password, prompt: Text(""))
                .accessibilityLabel(EmailAddressCard.password)
                .accessibilityIdentifier("email-password")
                .textContentType(.password)
                .submitLabel(.done)
                .focused($focus, equals: .password)
                .onSubmit { save() }
        }
        WideButton(user.email == nil ? EmailAddressCard.add : EmailAddressCard.change) { save() }
        if user.email != nil {
            WideButton(EmailAddressCard.remove) { remove() }
        }
    }

    private func muted(_ words: String) -> some View {
        Text(verbatim: words)
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// The address as typed, kept to the page's `maxlength`.
    private var email: Binding<String> {
        Binding(
            get: { form.email },
            set: {
                let kept = EmailField.limited($0)
                if kept != form.email { notAnAddress = false }
                form.email = kept
            }
        )
    }

    private func save() {
        guard busy == nil else { return }
        notAnAddress = false
        switch form.hold() {
        case .empty(let field):
            focus = field
        case .notAnAddress:
            notAnAddress = true
            focus = .email
        case nil:
            let body = form.changeBody
            send("Saving…", "Save the email address") {
                let saved = try await model.api.saveEmail(body)
                saidAndCleared(saved, EmailAddressCard.changed(to: saved.email?.address ?? body.email))
            }
        }
    }

    private func remove() {
        guard busy == nil else { return }
        notAnAddress = false
        let body = form.removeBody
        send("Saving…", "Remove the email address") {
            let saved = try await model.api.removeEmail(body)
            saidAndCleared(saved, EmailAddressCard.removed)
        }
    }

    private func resend() {
        guard busy == nil, let address = user.email?.address else { return }
        send("Sending…", "Send the email link") {
            try await model.api.resendEmailLink()
            error = nil
            done = EmailAddressCard.resent(to: address)
        }
    }

    private func saidAndCleared(_ saved: User, _ words: String) {
        model.update(saved)
        form = EmailAddressForm()
        error = nil
        done = words
    }

    /// Sends a request under the busy screen. A refusal is said, and what the card said before stays,
    /// as on the page.
    private func send(_ busyWords: String, _ task: String, _ request: @escaping @MainActor () async throws -> Void) {
        busy = busyWords
        focus = nil
        Task {
            do {
                try await withTimeInTheBackground(task, request)
            } catch {
                switch EmailAddressRefusal.from(error) {
                case .show(let message):
                    self.error = message
                case .showAndCheckTheAccount(let message):
                    self.error = message
                    try? await model.refreshUser()
                case .nothing:
                    break
                }
            }
            busy = nil
        }
    }
}
