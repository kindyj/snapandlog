import SnapLogCore
import SwiftUI

/// Settings, in the order of `viewSettings` in public/app.js: who is signed in, the daily calorie goal
/// (`GoalCard`), the protein goal (`ProteinGoalCard`), the AI estimates this month (`AIUseCard`), changing
/// the account's name (`RenameCard`), Signing in (`SigningInCard`), the email address (`EmailCard`), signing out, signing out everywhere
/// (`SignOutEverywhereCard`), feedback (`FeedbackCard`), deleting the account (`DeleteAccountCard`), the
/// policies, the acknowledgements and the GS1 licence (`LicencesView`, from the button above the version),
/// and the app's version. The rest of the website's Settings comes in later units of #31.
///
/// Selecting the tab starts every card again from the account, nothing said, as the page's
/// `go("settings")` clears its forms, its words and the deletion's second step, and asks for the AI
/// estimates again (`AIUseLoader`). An account with an email address, or one the AI is refused for want
/// of it, sends the email card's asks too (`EmailCardLoader`); Weight's "Set a goal weight" selects it
/// with the goal card on the plan at the goal weight (`openGoalWeight`). While a card's request is out,
/// the busy screen covers the tab bar too (`SignedInView`): nothing else can be pressed, as on the page,
/// so no card is started again before its answer comes.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    /// The tab shown: selecting this one starts the cards again.
    @Binding private var tab: AppTab
    /// Set by Weight's "Set a goal weight" as it selects this tab; taken when the cards start again.
    @Binding private var goalWeightAsked: Bool
    /// What the busy screen over the tabs says while a card's request is out.
    @Binding private var busy: String?
    @State private var signingOut = false
    @State private var showingLicences = false
    /// Counts the cards' starts: each is a new set of cards, with the account's values and nothing said.
    @State private var starts = 0
    /// The goal card last started from "Set a goal weight".
    @State private var goalAtWeight = false
    /// The cards have started for the selection of the tab that shows it now.
    @State private var started = false
    @State private var aiUse = AIUseLoader()
    @State private var emailAsks = EmailCardLoader()
    @Environment(\.scenePhase) private var scenePhase
    /// The goal card's field with the cursor.
    @FocusState private var goalFocus: GoalForm.Field?
    /// The protein goal's or the feedback's field with the cursor.
    @FocusState private var cardFocus: SettingsField?
    /// MARKETING_VERSION and CURRENT_PROJECT_VERSION in project.yml: the version the server is told, and
    /// the build, which tells one TestFlight build from the next.
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

    init(tab: Binding<AppTab>, goalWeightAsked: Binding<Bool>, busy: Binding<String?>) {
        _tab = tab
        _goalWeightAsked = goalWeightAsked
        _busy = busy
    }

    var body: some View {
        // A navigation stack for the Done over the number pads, which have no key to close them.
        NavigationStack {
            ScrollViewReader { scroller in
                Page {
                    ScreenTitle("Settings")
                    if let user = model.user {
                        Text(verbatim: user.isAdmin ? "Signed in as \(user.name) (admin)" : "Signed in as \(user.name)")
                            .foregroundStyle(Theme.muted)
                        GoalCard(user: user, atGoalWeight: goalAtWeight, busy: $busy, focus: $goalFocus, scroller: scroller)
                            .id(starts)
                        ProteinGoalCard(user: user, busy: $busy, focus: $cardFocus)
                            .id(starts)
                        AIUseCard(user: user, loader: aiUse)
                        RenameCard(user: user, busy: $busy)
                            .id(starts)
                        SigningInCard(user: user, busy: $busy)
                            .id(starts)
                        if user.hasPassword {
                            EmailCard(user: user, loader: emailAsks, busy: $busy)
                                .id(starts)
                        }
                    }
                    // Signs out at once, whatever the network (`AppModel.signOut`).
                    WideButton("Sign out") {
                        guard !signingOut, busy == nil else { return }
                        signingOut = true
                        Task { await model.signOut() }
                    }
                    .disabled(signingOut)
                    if let user = model.user {
                        SignOutEverywhereCard(busy: $busy)
                            .id(starts)
                        FeedbackCard(busy: $busy, focus: $cardFocus)
                            .id(starts)
                        // Set apart from what is above it, as on the website.
                        DeleteAccountCard(user: user, busy: $busy)
                            .id(starts)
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
                // Only while the goal card, the protein goal or the feedback has the cursor: the bar takes
                // every tap across it, and on iOS 26 it is see-through, so over the name's or the password's
                // keyboard (each with its own return key) it would cover a button beneath it.
                ToolbarItemGroup(placement: .keyboard) {
                    if goalFocus != nil || cardFocus != nil {
                        Spacer()
                        Button("Done") {
                            goalFocus = nil
                            cardFocus = nil
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $showingLicences) {
            LicencesView()
        }
        // Once for each selection of the tab, as Weight does.
        .onChange(of: tab, initial: true) { _, now in
            if now != .settings {
                started = false
            } else if !started {
                started = true
                startAgain()
            }
        }
        // Back from the browser, where the email's link was opened: is the address confirmed now?
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && tab == .settings {
                emailAsks.checkConfirmation(model)
            }
        }
    }

    /// `go("settings")`: every card starts again from the account, nothing said, the goal card on the
    /// plan at the goal weight after "Set a goal weight"; and the AI estimates are asked for again, with what
    /// the email card asks.
    private func startAgain() {
        goalAtWeight = goalWeightAsked
        goalWeightAsked = false
        goalFocus = nil
        cardFocus = nil
        starts += 1
        aiUse.load(model.api)
        emailAsks.loadConfig(model)
        emailAsks.checkConfirmation(model)
    }

    /// "Version 0.1.0 (1)": shown only when the server could read the version too (`AppVersion`).
    private var versionLine: String? {
        guard let version, AppVersion(version) != nil else { return nil }
        guard let build else { return "Version \(version)" }
        return "Version \(version) (\(build))"
    }
}

/// The fields of Settings' cards, other than the goal card's, that take the cursor, for the Done over
/// their keyboards.
enum SettingsField: Hashable {
    case protein, feedback
}
