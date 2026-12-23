import SnapLogCore
import SwiftUI
import UIKit

/// Which screen the app shows, from `AppModel`: "Update the app" over everything once any answer says
/// `app_too_old`; otherwise the check of a kept token, its failure, sign-in, or the signed-in tabs.
struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.updateNeeded {
                UpdateAppView()
            } else {
                switch model.phase {
                case .checking:
                    CheckingView()
                case .checkFailed(let message):
                    CheckFailedView(message: message)
                case .signedOut:
                    SignInView()
                case .signedIn:
                    SignedInView()
                }
            }
        }
        .task { await model.start() }
        // The phone does not lock itself while a download of Settings is under way, on any tab: locked, the
        // app gets about 30 seconds more, which a long photos download outlasts. iOS heeds this only while
        // the app is in front.
        .onChange(of: model.downloads.running != nil, initial: true) { _, underWay in
            UIApplication.shared.isIdleTimerDisabled = underWay
        }
    }
}

/// The signed-in tabs.
enum AppTab: Hashable {
    case today, weight, settings
}

/// Signed in: the tabs. Every tab but Settings waits for "Before you go on" while the account has not
/// agreed to the consent in force (`needs_consent`), as `render()` in public/app.js does; Settings
/// stays open past it. A new tab goes here, behind the same gate unless it is Settings. Today is told
/// which tab is shown, so a meal tapped while the day was loading opens only if Today still is.
/// Weight's "Set a goal weight" selects Settings with its goal card at the goal weight.
///
/// Settings' busy screen is drawn here, over the tab bar as well as the page, as the page's overlay
/// covers its whole window: while a save or a send of a Settings card is out, no tab can be selected,
/// so Settings is never started again under it and the answer reaches the card that sent it.
///
/// Back from the background, whichever tab is shown, the account is asked for again
/// (`AppModel.refreshUser`): the email's link may have been opened in the browser, or the plan changed on
/// the website, meanwhile. Not from `.inactive` only (a glance at the app switcher), nor at launch.
private struct SignedInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    /// The app went to the background since it last came back.
    @State private var wentAway = false
    @State private var tab = AppTab.today
    /// Weight's "Set a goal weight" was tapped; Settings takes it when its card starts again.
    @State private var goalWeightAsked = false
    /// What Settings' busy screen says while one of its cards' requests is out, or nil.
    @State private var settingsBusy: String?

    var body: some View {
        TabView(selection: $tab) {
            Tab("Today", systemImage: "sun.max", value: AppTab.today) {
                TodayView(tab: $tab)
                    .behindConsent("Go to Settings") { tab = .settings }
            }
            // Weight starts again each time it is selected, as the page's `go("weight")` does.
            Tab("Weight", systemImage: "scalemass", value: AppTab.weight) {
                WeightView(tab: $tab) {
                    goalWeightAsked = true
                    tab = .settings
                }
                .behindConsent("Go to Settings") { tab = .settings }
            }
            // Settings starts its cards again each time it is selected, as `go("settings")` does.
            Tab("Settings", systemImage: "gearshape", value: AppTab.settings) {
                SettingsView(tab: $tab, goalWeightAsked: $goalWeightAsked, busy: $settingsBusy)
            }
        }
        .overlay {
            if let settingsBusy {
                BusyOverlay(settingsBusy)
            }
        }
        .environment(\.goToSettings, { tab = .settings })
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: wentAway = true
            case .active where wentAway:
                wentAway = false
                Task { await model.refreshUser() }
            default: break
            }
        }
    }
}

/// `go("settings")`: selects the Settings tab, for a screen under another tab (`AINotice`). It closes no
/// sheet: one that offers it closes itself first (`ProductAmountView`).
nonisolated private struct GoToSettingsKey: EnvironmentKey {
    static let defaultValue: @MainActor () -> Void = {}
}

extension EnvironmentValues {
    nonisolated var goToSettings: @MainActor () -> Void {
        get { self[GoToSettingsKey.self] }
        set { self[GoToSettingsKey.self] = newValue }
    }
}

/// At launch, while a token kept from before is checked.
private struct CheckingView: View {
    var body: some View {
        VStack(spacing: 16) {
            Text("Snap and Log")
                .font(.title.bold())
                .foregroundStyle(Theme.ink)
            ProgressView()
                .controlSize(.large)
                .tint(Theme.brand)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
    }
}

/// The check of a kept token got no answer, or one that says nothing about the sign-in. The person is
/// not signed out for it: a phone with no signal at launch would otherwise lose its sign-in.
private struct CheckFailedView: View {
    let message: String
    @Environment(AppModel.self) private var model

    var body: some View {
        Page {
            ScreenTitle("Snap and Log")
            Card {
                Text("Your sign-in could not be checked.")
                    .foregroundStyle(Theme.ink)
                ErrorLine(message)
                PrimaryButton("Try again") {
                    Task { await model.checkAgain() }
                }
            }
            WideButton("Sign out") {
                Task { await model.signOut() }
            }
        }
    }
}
