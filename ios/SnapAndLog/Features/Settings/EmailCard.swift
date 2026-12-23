import Observation
import SnapLogCore
import SwiftUI

/// What the email address card asks for when Settings is selected. Held by `SettingsView`, as `AIUseLoader`
/// is, so each is asked once for a selection, however often the card is made.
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
    /// nothing. Opened on this phone, the app comes back to the front and asks for the account
    /// (`SignedInView`). Opened on another device the app has not left the front, so while an address waits
    /// for its link, selecting Settings asks too.
    func checkConfirmation(_ model: AppModel) {
        guard let user = model.user, EmailAddressCard.waitsForConfirmation(user) else { return }
        Task { await model.refreshUser() }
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
    /// What holds "Add" or "Change" back, said under its field until the next press or anything typed.
    @State private var held: EmailAddressForm.Hold?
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
            .onChange(of: form) { held = nil }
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
        heldWords(.email)
        LabelledField(label: EmailAddressCard.password) {
            SecureField(EmailAddressCard.password, text: $form.password, prompt: Text(""))
                .accessibilityLabel(EmailAddressCard.password)
                .accessibilityIdentifier("email-password")
                .textContentType(.password)
                .submitLabel(.done)
                .focused($focus, equals: .password)
                .onSubmit { save() }
        }
        heldWords(.password)
        WideButton(user.email == nil ? EmailAddressCard.add : EmailAddressCard.change) { save() }
        if user.email != nil {
            WideButton(EmailAddressCard.remove) { remove() }
        }
    }

    @ViewBuilder private func heldWords(_ field: EmailAddressForm.Field) -> some View {
        if let held, held.field == field {
            ErrorLine(held.words)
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
            set: { form.email = EmailField.limited($0) }
        )
    }

    private func save() {
        guard busy == nil else { return }
        held = form.hold()
        if let held {
            sayToVoiceOver(held.words)
            focus = held.field
            return
        }
        let body = form.changeBody
        send("Saving…", "Save the email address") {
            let saved = try await model.api.saveEmail(body)
            saidAndCleared(saved, EmailAddressCard.changed(to: saved.email?.address ?? body.email))
        }
    }

    private func remove() {
        guard busy == nil else { return }
        held = nil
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
                    await model.refreshUser()
                case .nothing:
                    break
                }
            }
            busy = nil
        }
    }
}
