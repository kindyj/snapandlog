import SnapLogCore
import SwiftUI

/// Settings: "AI estimates this month" (C7 of #31), the AI card of `viewSettings` in public/app.js, with
/// its words (`AIUsageCard`): how many estimates this month and what they cost, from GET /api/usage,
/// asked for each time Settings is selected (`AIUseLoader`); then, for an account in the free AI program
/// (`User.ai`), the server's heading, what is left or when more come, and the server's line for the
/// account, its times in the phone's own (`localWhen`). Like the page, it shows nothing until the first
/// answer, and keeps the last one while the next is out. A failure is said on the card, where the page
/// says it above "Save goal". An admin's screens are the website's alone, and none is here.
struct AIUseCard: View {
    private let user: User
    private let loader: AIUseLoader

    init(user: User, loader: AIUseLoader) {
        self.user = user
        self.loader = loader
    }

    var body: some View {
        if loader.usage != nil || loader.error != nil {
            Card {
                Text(AIUsageCard.title)
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.ink)
                if let usage = loader.usage {
                    Text(verbatim: AIUsageCard.estimates(usage))
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("ai-use-estimates")
                    if let unpriced = AIUsageCard.unpriced(usage) {
                        small(unpriced)
                    }
                }
                if let error = loader.error {
                    ErrorLine(error)
                }
                // As on the page, the program's lines are drawn with the month's numbers.
                if loader.usage != nil, let ai = user.ai {
                    Text(verbatim: ai.heading)
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: AIUsageCard.allowance(ai, when: localWhen))
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("ai-use-allowance")
                    if let note = ai.note {
                        small(AIUsageCard.note(note, when: localWhen))
                            .accessibilityIdentifier("ai-use-note")
                    }
                }
            }
        }
    }

    /// `.muted.small`.
    private func small(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// GET /api/usage for the AI card, asked again each time Settings is selected (`go("settings")`), from
/// `SettingsView`. Not a `.task` on the card: a tab's view appears again when the tab is selected, and a
/// task would then ask once for its appearing and once more for the selection.
@Observable
final class AIUseLoader {
    /// The last answer, kept while the next is out, as the page keeps `state.usage`.
    private(set) var usage: AIUsage?
    /// Why the last ask failed, until the next.
    private(set) var error: String?
    @ObservationIgnored private var asking: Task<Void, Never>?

    func load(_ api: APIClient) {
        asking?.cancel()
        error = nil
        asking = Task {
            do {
                let answer = try await api.usage()
                // An ask cancelled by the next never writes over that one's answer, however late it ends.
                guard !Task.isCancelled else { return }
                usage = answer
            } catch {
                // Nothing for an ask cancelled by the next, or an answer thrown away.
                guard !Task.isCancelled, let message = APIError.message(for: error) else { return }
                self.error = message
            }
        }
    }
}
