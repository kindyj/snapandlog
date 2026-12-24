#if DEBUG
import AuthenticationServices
import Foundation
import SwiftUI

/// Stands in for Apple's sheet in a Debug build launched with `SNAPLOG_TEST_APPLE`, as the UI tests need:
/// the simulator in CI has no Apple Account to sign in with. None of this is in a Release build: the
/// whole file is inside `#if DEBUG`, and so is the one place that chooses it (`AppleAuthorization`).
///
/// `SNAPLOG_TEST_APPLE` is a list of what each showing of the sheet comes to, in turn, separated by
/// commas, the last repeating: "cancel" (the person closed it), "fail" (it failed), or the name of a
/// made-up Apple account, such as "pat", which signs in. Its identity token is the one `fakeApple` in
/// server/apple.js takes, `fake:<account>:<the nonce's claim>`, so a server run with that stand-in
/// takes it too. `SNAPLOG_TEST_APPLE_NAME` is the given name handed over with the first sign-in only,
/// as Apple hands it over.
final class AppleStandIn: AppleAuthorizing {
    static let setting = "SNAPLOG_TEST_APPLE"
    static let nameSetting = "SNAPLOG_TEST_APPLE_NAME"

    private var outcomes: [String]
    private var givenName: String?

    /// Nil when the launch environment does not ask for it.
    init?(environment: [String: String]) {
        guard let list = environment[Self.setting] else { return nil }
        let asked = list.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        // A wrong setting stops the app rather than showing Apple's real sheet in a test.
        guard !asked.isEmpty else { fatalError("\(Self.setting) is empty") }
        for outcome in asked where outcome != "cancel" && outcome != "fail" {
            guard outcome.range(of: #"^[a-z0-9-]{1,40}$"#, options: .regularExpression) != nil else {
                fatalError("\(Self.setting) is a list of cancel, fail, or an account name of a-z, 0-9 and -: \(list)")
            }
        }
        outcomes = asked
        givenName = environment[Self.nameSetting]
    }

    func authorize(nonceClaim: String, controller: AuthorizationController) async throws -> AppleCredential {
        let outcome = outcomes.count > 1 ? outcomes.removeFirst() : outcomes[0]
        // As long as the real sheet takes to come and go, about, so a screenshot can catch what is under it.
        try? await Task.sleep(for: .milliseconds(300))
        switch outcome {
        case "cancel":
            throw AppleSheetError.cancelled
        case "fail":
            throw AppleSheetError.failed
        default:
            defer { givenName = nil }
            return AppleCredential(identityToken: "fake:\(outcome):\(nonceClaim)", givenName: givenName, authorizationCode: "fake-code:\(outcome)")
        }
    }
}
#endif
