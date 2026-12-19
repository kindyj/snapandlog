import AuthenticationServices
import SnapLogCore
import SwiftUI

/// Google's page, the one step of Sign in with Google no test can drive (#351): behind this protocol so
/// that a Debug build can stand in for it (`GoogleStandIn`) when a UI test asks. `nonceClaim` is what the
/// ID token must carry as its nonce, `GoogleNonce.claim`. Gives the ID token Google made for the app's
/// client; throws `GoogleSignInError`.
@MainActor
protocol GoogleAuthorizing {
    func authorize(nonceClaim: String, session: WebAuthenticationSession) async throws -> String
}

@MainActor
enum GoogleAuthorization {
    /// What the app shows: Google's page. In a Debug build launched with `SNAPLOG_TEST_GOOGLE`, the
    /// stand-in instead. A Release build has no stand-in and no way to skip Google's page.
    static let current: any GoogleAuthorizing = {
        #if DEBUG
        if let standIn = GoogleStandIn(environment: ProcessInfo.processInfo.environment) {
            return standIn
        }
        #endif
        return GoogleSheet()
    }()
}

/// Google's own page in the system's browser sheet, through SwiftUI's `WebAuthenticationSession` (the
/// view's `@Environment(\.webAuthenticationSession)`, an `ASWebAuthenticationSession`), then the code
/// exchanged for the ID token at Google's token endpoint (`GoogleOAuth.Flow`). The sheet hands back only
/// an address with the app's own scheme, to this session alone; with PKCE, a code caught on its way is
/// worth nothing without the verifier, which never leaves the phone but to Google.
///
/// The sheet shares Safari's cookies (`.shared`), as Google's own iOS library does, so a person signed in
/// to Google in Safari picks the account without typing the password again; iOS first asks whether the app
/// may use google.com to sign in. Google is asked to show the choice of account every time
/// (`prompt=select_account`), so a shared phone does not sign in the last person by itself.
private struct GoogleSheet: GoogleAuthorizing {
    /// One session for every code exchange, kept as the API client keeps its own: it holds no cookie,
    /// cache or credential between requests, and follows no redirect (`URLSessionTransport.makeSession`).
    private static let tokenEndpoint = URLSessionTransport(session: URLSessionTransport.makeSession())

    func authorize(nonceClaim: String, session: WebAuthenticationSession) async throws -> String {
        let flow = GoogleOAuth.Flow.random(nonceClaim: nonceClaim)
        let callback: URL
        do {
            callback = try await session.authenticate(
                using: flow.authorizationURL,
                callback: .customScheme(GoogleOAuth.redirectScheme),
                preferredBrowserSession: .shared,
                additionalHeaderFields: [:]
            )
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            throw GoogleSignInError.cancelled
        } catch is CancellationError {
            throw GoogleSignInError.cancelled
        } catch {
            throw GoogleSignInError.failed
        }
        let code = try flow.code(from: callback)
        return try await flow.idToken(code: code, transport: Self.tokenEndpoint)
    }
}
