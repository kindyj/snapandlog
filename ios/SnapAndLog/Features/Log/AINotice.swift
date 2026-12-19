import SnapLogCore
import SwiftUI

/// `aiLockedNotice()` or `aiOutNotice(ai)`: why the AI is not offered, said where it would be, on the Log
/// screen and the label screen (`LogFood.ai(for:)`). Shows nothing while the AI is offered. The page's "Go to
/// Settings" is left out: the app's Settings has no email address or Google account to add yet.
struct AINotice: View {
    let offer: LogFood.AI

    @Environment(AppModel.self) private var model
    /// GET /api/config, asked for only when the locked notice needs to know what this server can do.
    @State private var config: Config?

    var body: some View {
        switch offer {
        case .needsEmail:
            card(LogFood.lockedNotice(mail: config?.mail ?? false, google: config?.google ?? false), loaded: config != nil)
                .task { await loadConfig() }
        case .out(let allowance):
            card(LogFood.outNotice(allowance, when: Self.localWhen), loaded: true)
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
        }
    }

    /// The locked notice's words need to know whether this server sends email and links Google.
    private func loadConfig() async {
        guard config == nil else { return }
        config = try? await model.api.config()
    }

    /// `localWhen`: "December 31 at 7:00 PM", as the phone writes a long month, the day and the time.
    private static func localWhen(_ date: Date) -> String {
        date.formatted(.dateTime.month(.wide).day().hour().minute())
    }
}
