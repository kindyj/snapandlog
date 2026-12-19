#if DEBUG
import AuthenticationServices
import Foundation
import SnapLogCore
import SwiftUI

/// Stands in for Google's page in a Debug build launched with `SNAPLOG_TEST_GOOGLE`, as the UI tests need:
/// the simulator in CI has no Google account to sign in with, and no test can drive the page. None of
/// this is in a Release build: the whole file is inside `#if DEBUG`, and so is the one place that chooses
/// it (`GoogleAuthorization`).
///
/// `SNAPLOG_TEST_GOOGLE` is a list of what each trip to Google's page comes to, in turn, separated by
/// commas, the last repeating: "cancel" (the person closed the sheet or said no), "fail" (it failed), or
/// the name of a made-up Google account, such as "pat", which signs in. Its ID token is the one
/// `fakeGoogleApp` in server/google.js takes, `fake:<account>:<the nonce's claim>`, so a server run with
/// `FAKE_GOOGLE=1` takes it too.
final class GoogleStandIn: GoogleAuthorizing {
    static let setting = "SNAPLOG_TEST_GOOGLE"

    private var outcomes: [String]

    /// Nil when the launch environment does not ask for it.
    init?(environment: [String: String]) {
        guard let list = environment[Self.setting] else { return nil }
        let asked = list.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        // A wrong setting stops the app rather than opening Google's real page in a test.
        guard !asked.isEmpty else { fatalError("\(Self.setting) is empty") }
        for outcome in asked where outcome != "cancel" && outcome != "fail" {
            guard outcome.range(of: #"^[a-z0-9-]{1,40}$"#, options: .regularExpression) != nil else {
                fatalError("\(Self.setting) is a list of cancel, fail, or an account name of a-z, 0-9 and -: \(list)")
            }
        }
        outcomes = asked
    }

    func authorize(nonceClaim: String, session: WebAuthenticationSession) async throws -> String {
        let outcome = outcomes.count > 1 ? outcomes.removeFirst() : outcomes[0]
        // As long as the real sheet takes to come and go, about, so a screenshot can catch what is under it.
        try? await Task.sleep(for: .milliseconds(300))
        switch outcome {
        case "cancel":
            throw GoogleSignInError.cancelled
        case "fail":
            throw GoogleSignInError.failed
        default:
            return "fake:\(outcome):\(nonceClaim)"
        }
    }
}
#endif
