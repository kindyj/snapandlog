import SnapLogCore
import SwiftUI

/// "Before you go on" (`viewConsent` in public/app.js, issues #260 and #335), with its words, for an account
/// whose newest consent is not to the wording in force (`needs_consent`): the two boxes sign-up asks, the
/// consent in `/api/config`'s own words and version, never words kept in the app, and "Agree and go on",
/// which sends them to POST /api/me/consent as the website does. An account that signs in only with Apple
/// cannot sign in on the website, so this is its only way to agree.
///
/// Every tab but Settings waits behind it (`behindConsent`), and so does a sheet. Settings stays open past it,
/// with the way to delete the account instead.
struct ConsentNeededView: View {
    /// The button for not agreeing now: "Go to Settings", as the tab bar is hidden on a screen opened from
    /// Today; in a sheet, which covers the tabs, a way to close it.
    let leave: String
    let action: () -> Void
    @Environment(AppModel.self) private var model
    /// Nil until `/api/config` has come.
    @State private var form: ConsentForm?
    /// Why `/api/config` could not be had, shown with "Try again".
    @State private var loadError: String?
    @State private var loading = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Page {
            ScreenTitle("Before you go on")
            Card {
                Text("Snap and Log now asks you to say that you are 18 or older, and for your consent to keep your health data. What you have logged is still here.")
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let form {
                    CheckBox("I am 18 or older.", isOn: adult, id: "consent-adult")
                    CheckBox(form.wording.text, isOn: consent, id: "consent-health")
                    LegalLinks()
                    if let error {
                        ErrorLine(error)
                    }
                    PrimaryButton("Agree and go on") { agree() }
                } else if let loadError {
                    ErrorLine(loadError)
                    WideButton("Try again") {
                        Task { await load() }
                    }
                } else {
                    ProgressView()
                        .tint(Theme.brand)
                        .frame(maxWidth: .infinity, minHeight: 46)
                }
                // The website's sentence also names downloading the data, which the app's Settings cannot
                // do yet: put it back when it can.
                Text("If you do not agree, Settings is where you can delete your account.")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                WideButton(leave) { action() }
            }
        }
        .overlay {
            if busy {
                BusyOverlay("Saving…")
            }
        }
        // Asked once; after a failure, only "Try again" asks again.
        .task {
            if form == nil, loadError == nil {
                await load()
            }
        }
    }

    private var adult: Binding<Bool> {
        Binding(get: { form?.adult ?? false }, set: { form?.adult = $0 })
    }

    private var consent: Binding<Bool> {
        Binding(get: { form?.consent ?? false }, set: { form?.consent = $0 })
    }

    /// GET /api/config: the consent's words and version to show.
    private func load() async {
        guard !loading else { return }
        loading = true
        loadError = nil
        do {
            let config = try await model.api.config()
            form = ConsentForm(wording: config.consent)
        } catch {
            loadError = APIError.message(for: error)
        }
        loading = false
    }

    /// POST /api/me/consent. Agreed, the account comes back with `needs_consent` false, and what this stood in
    /// front of is shown, as it was.
    private func agree() {
        guard !busy, let form else { return }
        busy = true
        error = nil
        let sent = form.body
        Task {
            do {
                let user = try await model.api.agreeToConsent(sent)
                model.update(user)
            } catch {
                switch ConsentRefusal.from(error) {
                case .show(let message):
                    self.error = message
                case .showAndCheckTheWording(let message):
                    // The server's sentence says to reload the page, which the app has not got.
                    let check = await checkTheWording()
                    self.error = ConsentForm.afterConflict(message, check)
                case .nothing:
                    break
                }
            }
            busy = false
        }
    }

    /// After a 409, which says the consent's wording changed since it was shown: the config again, and if
    /// the wording is new, its words are shown and its box is unticked.
    private func checkTheWording() async -> WordingCheck {
        guard let fresh = try? await model.api.config() else { return .failed }
        return form?.show(fresh.consent) == true ? .changed : .unchanged
    }
}
