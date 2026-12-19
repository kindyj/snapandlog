import SnapLogCore
import SwiftUI

/// Settings: "Send feedback" (C7 of #31), `feedbackCard` in public/app.js, with its words
/// (`FeedbackForm`): a message of up to 2,000 characters for the people who run the app, POST
/// /api/feedback under "Sending…". The card says nobody answers. Taken, the field empties and the thanks is
/// shown; refused, the server's words are said (its limits among them) and the message is kept. What the
/// people who run the app read is the website's admin screen, not here.
struct FeedbackCard: View {
    @Environment(AppModel.self) private var model
    /// What the busy screen over the tabs says while the message is sent.
    @Binding private var busy: String?
    private let focus: FocusState<SettingsField?>.Binding
    @State private var form = FeedbackForm()

    init(busy: Binding<String?>, focus: FocusState<SettingsField?>.Binding) {
        _busy = busy
        self.focus = focus
    }

    var body: some View {
        Card {
            Text(FeedbackForm.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            Text(FeedbackForm.label)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            // `<textarea rows="4" maxlength="2000">`: four lines high, growing with what is typed.
            TextField(FeedbackForm.fieldName, text: $form.text, prompt: Text(FeedbackForm.placeholder), axis: .vertical)
                .lineLimit(4...)
                .focused(focus, equals: .feedback)
                .foregroundStyle(Theme.ink)
                .padding(10)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line, lineWidth: 1) }
                .accessibilityLabel(FeedbackForm.fieldName)
                .accessibilityIdentifier("feedback-text")
            Text(FeedbackForm.note)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let error = form.error {
                ErrorLine(error)
            }
            if form.sent {
                Text(FeedbackForm.thanks)
                    .foregroundStyle(Theme.brand)
                    .fixedSize(horizontal: false, vertical: true)
            }
            WideButton(FeedbackForm.button) { send() }
        }
    }

    private func send() {
        guard busy == nil else { return }
        // Empty: "Write a message first.", and nothing sent.
        guard let body = form.send() else { return }
        focus.wrappedValue = nil
        busy = "Sending…"
        Task {
            do {
                try await withTimeInTheBackground("Send feedback") {
                    try await model.api.sendFeedback(body)
                }
                form.wasSent()
            } catch {
                form.wasRefused(error)
            }
            busy = nil
        }
    }
}
