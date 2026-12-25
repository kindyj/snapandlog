import SnapLogCore
import SwiftUI

/// Settings: the account's name, and changing it (#336), as `nameCard` in public/app.js, with its words.
/// An account with a password confirms with it (`AccountRenameForm.asksForThePassword`); one with only
/// Apple or Google does not. The server holds a new name to the rules of a name at sign-up, and each
/// refusal is its own sentence (`AccountRenameRefusal`), the daily cap's 429 among them. A name made up
/// at an Apple sign-up, such as "Member 4821", is changed here.
struct RenameCard: View {
    @Environment(AppModel.self) private var model
    private let user: User
    /// What the busy screen over Settings says, while the name is being changed.
    @Binding private var busy: String?
    @State private var form = AccountRenameForm()
    @State private var error: String?
    @State private var done: String?
    /// The empty field that holds the change back, until the next press or anything typed.
    @State private var held: Held<AccountRenameForm.Field>?
    @FocusState private var focus: AccountRenameForm.Field?

    init(user: User, busy: Binding<String?>) {
        self.user = user
        _busy = busy
    }

    private var askPassword: Bool { AccountRenameForm.asksForThePassword(user) }

    var body: some View {
        Card {
            Text("Your name")
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            Text(verbatim: askPassword ? "\(user.name): you sign in with it and your password." : user.name)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("rename-current")
            LabelledField(label: "A new name") {
                TextField("A new name", text: name, prompt: Text(""))
                    .accessibilityLabel("A new name")
                    .accessibilityIdentifier("rename-name")
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(askPassword ? .next : .done)
                    .focused($focus, equals: .name)
                    .onSubmit { if askPassword { focus = .password } else { save() } }
            }
            HeldLine(held, at: .name)
            if askPassword {
                LabelledField(label: "Your password, to confirm") {
                    SecureField("Your password, to confirm", text: $form.password, prompt: Text(""))
                        .accessibilityLabel("Your password, to confirm")
                        .accessibilityIdentifier("rename-password")
                        .textContentType(.password)
                        .submitLabel(.done)
                        .focused($focus, equals: .password)
                        .onSubmit { save() }
                }
                HeldLine(held, at: .password)
            }
            WideButton("Change the name") { save() }
            if let error {
                ErrorLine(error)
            }
            if let done {
                Text(verbatim: done)
                    .foregroundStyle(Theme.brand)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onChange(of: form) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
    }

    /// The name as typed, kept to 30 as the sign-up's field keeps it (`AccountName.limited`).
    private var name: Binding<String> {
        Binding(get: { form.name }, set: { form.name = AccountName.limited($0) })
    }

    private func save() {
        guard busy == nil else { return }
        // Empty `required` fields: nothing is sent, and the first says so, the cursor in it, as in a
        // browser.
        let missing = form.missing(askingForThePassword: askPassword)
        held = missing.map { Held($0, AccountRenameForm.words(missing: $0)) }
        if let missing {
            focus = missing
            return
        }
        busy = "Saving…"
        error = nil
        done = nil
        focus = nil
        let sent = form.body(askingForThePassword: askPassword)
        Task {
            do {
                let renamed = try await model.api.rename(sent)
                model.update(renamed)
                form = AccountRenameForm()
                done = AccountRenameForm.done(renamed)
            } catch {
                switch AccountRenameRefusal.from(error) {
                case .show(let message):
                    self.error = message
                case .nothing:
                    break
                }
            }
            busy = nil
        }
    }
}
