import AuthenticationServices
import SnapLogCore
import SwiftUI

/// What Apple's sheet hands the app for a Sign in with Apple (issue #51).
nonisolated struct AppleCredential: Equatable, Sendable {
    /// The identity token, a JWT the server checks against Apple's keys (server/apple.js), as text.
    let identityToken: String
    /// The given name the person shared, which Apple hands over at the first authorization for this app
    /// only, and nil every time after.
    let givenName: String?
    /// The authorization code, as text: single use and good for five minutes, so it is sent at once. Nil
    /// when Apple gave none, which stops nothing.
    let authorizationCode: String?
}

/// Why Apple's sheet handed nothing over.
nonisolated enum AppleSheetError: Error, Equatable {
    /// The person closed the sheet: not an error, so nothing is said.
    case cancelled
    /// Anything else: no Apple Account on the phone, no network to Apple, a credential with no token.
    case failed

    /// What a screen says for `failed`.
    static let sentence = "Sign in with Apple did not finish. Try again."
}

/// Apple's sheet, the one step of Sign in with Apple no test can drive: behind this protocol so that a
/// Debug build can stand in for it (`AppleStandIn`) when a UI test asks. `nonceClaim` is what the
/// request carries as its nonce, `AppleNonce.claim`. Throws `AppleSheetError`.
@MainActor
protocol AppleAuthorizing {
    func authorize(nonceClaim: String, controller: AuthorizationController) async throws -> AppleCredential
}

@MainActor
enum AppleAuthorization {
    /// The sheet the app shows: Apple's. In a Debug build launched with `SNAPLOG_TEST_APPLE`, the
    /// stand-in instead. A Release build has no stand-in and no way to skip Apple's sheet.
    static let current: any AppleAuthorizing = {
        #if DEBUG
        if let standIn = AppleStandIn(environment: ProcessInfo.processInfo.environment) {
            return standIn
        }
        #endif
        return AppleSheet()
    }()
}

/// Apple's own sheet, through SwiftUI's `AuthorizationController` (the view's
/// `@Environment(\.authorizationController)`), which presents it from the view's window.
///
/// Not SwiftUI's `SignInWithAppleButton`: its request is filled in synchronously as it is tapped, so the
/// nonce would have to be fetched before the tap, and a nonce lasts ten minutes, is spent by one try and
/// is void after the server restarts. Here the nonce is asked for when the button is tapped, then the
/// sheet is shown.
private struct AppleSheet: AppleAuthorizing {
    func authorize(nonceClaim: String, controller: AuthorizationController) async throws -> AppleCredential {
        let request = ASAuthorizationAppleIDProvider().createRequest()
        // The name only for the sign-up's suggested name, and the address only to be shown: the server
        // takes both from Apple at the first authorization (docs/accounts-and-sign-in.md).
        request.requestedScopes = [.fullName, .email]
        request.nonce = nonceClaim
        let result: ASAuthorizationResult
        do {
            result = try await controller.performRequest(request)
        } catch let error as ASAuthorizationError where error.code == .canceled {
            throw AppleSheetError.cancelled
        } catch is CancellationError {
            throw AppleSheetError.cancelled
        } catch {
            throw AppleSheetError.failed
        }
        guard case .appleID(let credential) = result,
              let data = credential.identityToken,
              let token = String(data: data, encoding: .utf8)
        else { throw AppleSheetError.failed }
        return AppleCredential(
            identityToken: token, givenName: credential.fullName?.givenName,
            authorizationCode: credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }
        )
    }
}
