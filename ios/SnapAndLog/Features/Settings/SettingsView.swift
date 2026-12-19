import SnapLogCore
import SwiftUI

/// Settings: who is signed in, the daily calorie goal (`GoalCard`), changing the account's name
/// (`RenameCard`), Signing in (`SigningInCard`), signing out, deleting the account (`DeleteAccountCard`), the policies, the
/// acknowledgements and the GS1 licence (`LicencesView`, from the button above the version), and the
/// app's version. The rest of the website's Settings (`viewSettings` in public/app.js) comes in later
/// units of #31. It sends nothing when it appears.
///
/// Selecting the tab starts the goal card again from the account, as the page's `go("settings")` does;
/// Weight's "Set a goal weight" selects it with the card on the plan at the goal weight
/// (`openGoalWeight`).
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    /// The tab shown: selecting this one starts the goal card again.
    @Binding private var tab: AppTab
    /// Set by Weight's "Set a goal weight" as it selects this tab; taken when the card starts again.
    @Binding private var goalWeightAsked: Bool
    @State private var signingOut = false
    @State private var showingLicences = false
    /// What the busy screen says while the goal is saved, the name changed, or the account deleted.
    @State private var busy: String?
    /// Counts the goal card's starts: each is a new card, with the account's goal and nothing said.
    @State private var goalStarts = 0
    /// The card last started from "Set a goal weight".
    @State private var goalAtWeight = false
    /// The card has started for the selection of the tab that shows it now.
    @State private var started = false
    /// The goal card's field with the cursor.
    @FocusState private var goalFocus: GoalForm.Field?
    /// MARKETING_VERSION and CURRENT_PROJECT_VERSION in project.yml: the version the server is told, and
    /// the build, which tells one TestFlight build from the next.
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

    init(tab: Binding<AppTab>, goalWeightAsked: Binding<Bool>) {
        _tab = tab
        _goalWeightAsked = goalWeightAsked
    }

    var body: some View {
        // A navigation stack for the Done over the goal card's number pads, which have no key to close them.
        NavigationStack {
            ScrollViewReader { scroller in
                Page {
                    ScreenTitle("Settings")
                    if let user = model.user {
                        Text(verbatim: user.isAdmin ? "Signed in as \(user.name) (admin)" : "Signed in as \(user.name)")
                            .foregroundStyle(Theme.muted)
                        GoalCard(user: user, atGoalWeight: goalAtWeight, busy: $busy, focus: $goalFocus, scroller: scroller)
                            .id(goalStarts)
                        RenameCard(user: user, busy: $busy)
                        SigningInCard(user: user, busy: $busy)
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
                    // The licence of the GS1 Barcode Syntax Dictionary, whose table of Application Identifiers the
                    // app carries, in full (`LicencesView`); the website's page of credits is linked from there.
                    Button("Acknowledgements and licences") { showingLicences = true }
                        .font(.footnote)
                        .tint(Theme.brand)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("licences-button")
                    if let versionLine {
                        Text(verbatim: versionLine)
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                            .frame(maxWidth: .infinity)
                    }
                }
            }
            // No navigation bar: `Page` covers the clock with a strip of the page's colour.
            .toolbar(.hidden, for: .navigationBar)
            .toolbar {
                // Only while the goal card has the cursor: the bar takes every tap across it, and on iOS 26
                // it is see-through, so over the name's or the password's keyboard (each with its own
                // return key) it would cover a button beneath it.
                ToolbarItemGroup(placement: .keyboard) {
                    if goalFocus != nil {
                        Spacer()
                        Button("Done") { goalFocus = nil }
                    }
                }
            }
        }
        .sheet(isPresented: $showingLicences) {
            LicencesView()
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        // Once for each selection of the tab, as Weight does.
        .onChange(of: tab, initial: true) { _, now in
            if now != .settings {
                started = false
            } else if !started {
                started = true
                startGoalAgain()
            }
        }
    }

    /// `go("settings")`: the goal card starts again from the account, nothing said; after "Set a goal
    /// weight", on the plan at the goal weight.
    private func startGoalAgain() {
        goalAtWeight = goalWeightAsked
        goalWeightAsked = false
        goalFocus = nil
        goalStarts += 1
    }

    /// "Version 0.1.0 (1)": shown only when the server could read the version too (`AppVersion`).
    private var versionLine: String? {
        guard let version, AppVersion(version) != nil else { return nil }
        guard let build else { return "Version \(version)" }
        return "Version \(version) (\(build))"
    }
}
