import SnapLogCore
import SwiftUI

/// `aiLockedNotice()` or `aiOutNotice(ai)`: why the AI is not offered, said where it would be, on the Log
/// screen and the label screen (`LogFood.ai(for:)`). Shows nothing while the AI is offered. Where Settings has
/// a way to turn the AI on, "Go to Settings" selects its tab, as the page's button does (`go("settings")`).
/// The screen stays as it was under Today, with the AI once the account has it. A screen that shows this in a
/// sheet gives it a `goToSettings` that closes the sheet first (`ProductAmountView`).
struct AINotice: View {
    let offer: LogFood.AI

    @Environment(AppModel.self) private var model
    @Environment(\.goToSettings) private var goToSettings
    /// GET /api/config, asked for only when the locked notice needs to know what this server can do.
    @State private var config: Config?
    /// Why it could not be had, shown with "Try again".
    @State private var configError: String?

    var body: some View {
        switch offer {
        case .needsEmail:
            card(config.map { LogFood.lockedNotice($0) } ?? LogFood.lockedNotice(mail: false, google: false), loaded: config != nil)
                .task { await loadConfig() }
        case .out(let allowance):
            card(LogFood.outNotice(allowance, when: localWhen), loaded: true)
        case .estimate:
            EmptyView()
        }
    }

    private func card(_ notice: LogFood.Notice, loaded: Bool) -> some View {
        Card {
            Text(notice.heading)
                .fontWeight(.bold)
                .foregroundStyle(Theme.ink)
            // The locked notice's words depend on the server's settings, so they wait for them.
            if loaded {
                Text(notice.text)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(notice.meanwhile)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if !loaded, let configError {
                ErrorLine(configError)
                WideButton("Try again") { Task { await loadConfig() } }
            }
            if loaded, notice.offersSettings {
                WideButton(LogFood.goToSettings) { goToSettings() }
            }
        }
    }

    /// The locked notice's words need to know whether this server sends email and links Google.
    private func loadConfig() async {
        guard config == nil else { return }
        configError = nil
        do {
            config = try await model.api.config()
        } catch {
            // Gone from the screen before the answer: it asks again should it come back.
            guard !Task.isCancelled else { return }
            configError = APIError.message(for: error)
        }
    }
}
