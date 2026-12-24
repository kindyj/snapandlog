import SnapLogCore
import SwiftUI

/// Settings: the daily protein goal (C7 of #31), `proteinCard` in public/app.js, with its words
/// (`ProteinGoalForm`). Empty, the goal is 1 g per pound of the goal weight, which the line under the
/// field says, from the account as it is now. Save checks the number as Safari checks the page's field,
/// then as the page does, and sends PUT /api/protein-goal under "Saving…"; saved, the card starts again
/// from the account as answered, and Today's protein line shows the new goal the next time its day loads,
/// as Today asks for its day each time it is shown. A refusal is said on the card, the number kept.
struct ProteinGoalCard: View {
    @Environment(AppModel.self) private var model
    private let user: User
    /// What the busy screen over the tabs says while the goal is saved.
    @Binding private var busy: String?
    private let focus: FocusState<SettingsField?>.Binding
    @State private var form: ProteinGoalForm
    @State private var error: String?

    init(user: User, busy: Binding<String?>, focus: FocusState<SettingsField?>.Binding) {
        self.user = user
        _busy = busy
        self.focus = focus
        _form = State(initialValue: ProteinGoalForm(user: user))
    }

    var body: some View {
        Card {
            LabelledField(label: ProteinGoalForm.label) {
                TextField(ProteinGoalForm.label, text: $form.value, prompt: Theme.placeholder(ProteinGoalForm.placeholder(user)))
                    // `inputmode="numeric"`: digits only.
                    .keyboardType(.numberPad)
                    .focused(focus, equals: .protein)
                    .accessibilityLabel(ProteinGoalForm.label)
                    .accessibilityIdentifier("protein-goal")
            }
            Text(verbatim: ProteinGoalForm.line(user) { $0.formatted() })
                .font(.callout)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("protein-goal-line")
            if let error {
                ErrorLine(error)
            }
            PrimaryButton(ProteinGoalForm.button) { save() }
        }
    }

    private func save() {
        guard busy == nil else { return }
        let body: ProteinGoalBody
        switch form.check() {
        case .refused(let words):
            // Said above Save, the keyboard left as it was: the cursor put back in the field, as a browser
            // does, brings up the number pad over these words, which sit below the field.
            error = words
            return
        case .send(let checked):
            body = checked
        }
        error = nil
        focus.wrappedValue = nil
        busy = "Saving…"
        Task {
            do {
                let saved = try await withTimeInTheBackground("Save the protein goal") {
                    try await model.api.saveProteinGoal(body)
                }
                model.update(saved)
                form = ProteinGoalForm(user: saved)
            } catch {
                if let message = APIError.message(for: error) { self.error = message }
            }
            busy = nil
        }
    }
}
