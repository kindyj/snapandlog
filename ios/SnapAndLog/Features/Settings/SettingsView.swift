import SnapLogCore
import SwiftUI

/// Settings: who is signed in, changing the account's name (`RenameCard`), signing out, deleting the
/// account (`DeleteAccountCard`), the policies, and the app's version. The rest of the website's Settings (`viewSettings` in public/app.js) comes in
/// later units of #31. It sends nothing when it appears.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var signingOut = false
    /// What the busy screen says while the account is being deleted.
    @State private var busy: String?
    /// MARKETING_VERSION and CURRENT_PROJECT_VERSION in project.yml: the version the server is told, and
    /// the build, which tells one TestFlight build from the next.
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

    var body: some View {
        Page {
            ScreenTitle("Settings")
            if let user = model.user {
                Text(verbatim: user.isAdmin ? "Signed in as \(user.name) (admin)" : "Signed in as \(user.name)")
                    .foregroundStyle(Theme.muted)
                RenameCard(user: user, busy: $busy)
            }
            // Signs out at once, whatever the network (`AppModel.signOut`).
            WideButton("Sign out") {
                guard !signingOut, busy == nil else { return }
                signingOut = true
                Task { await model.signOut() }
            }
            .disabled(signingOut)
            if let user = model.user {
                // Set apart from Sign out above it, as on the website.
                DeleteAccountCard(user: user, busy: $busy)
                    .padding(.top, 16)
            }
            LegalLinks()
                .padding(.top, 12)
            // The GS1 Barcode Syntax Dictionary's Apache-2.0 licence and the other credits, as the website's
            // Settings links them (#377).
            Text("[Acknowledgements and licences](https://snapandlog.com/licenses.html)")
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity)
            if let versionLine {
                Text(verbatim: versionLine)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity)
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
    }

    /// "Version 0.1.0 (1)": shown only when the server could read the version too (`AppVersion`).
    private var versionLine: String? {
        guard let version, AppVersion(version) != nil else { return nil }
        guard let build else { return "Version \(version)" }
        return "Version \(version) (\(build))"
    }
}
