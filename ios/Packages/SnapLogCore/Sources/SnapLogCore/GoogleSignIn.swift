import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Sign in with Google in the iPhone app (#351), everything of it that needs no screen: the request to
/// Google's page and the answer it sends back, the code exchanged for an ID token, the sign-up form after
/// it, what each refusal leads to, and the words of Settings' "Signing in" card. Tested on Linux in
/// GoogleSignInTests.swift; the server's answers are its own (GoogleAnswers). docs/ios.md, "Sign in with
/// Google".
///
/// The app signs in to Google itself, as an installed app: Google's page in the system's browser sheet
/// (ASWebAuthenticationSession, in the app target), the authorization code flow with PKCE against the
/// app's own OAuth client of type iOS, which has no secret (Google's "OAuth 2.0 for iOS & Desktop Apps",
/// developers.google.com/identity/protocols/oauth2/native-app). The ID token Google gives back goes to
/// the server with the nonce it carries; the server checks it (`makeGoogleApp` in server/google.js).
public enum GoogleOAuth {
    /// The id of the app's OAuth client at Google, of type iOS: not a secret, and the live server's
    /// `GOOGLE_IOS_CLIENT_ID` (docs/hosting.md). `/api/config` does not send it, so it is built in. An
    /// ID token Google makes for it names it as its audience, which the server requires.
    public static let clientID = "854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1.apps.googleusercontent.com"

    /// The scheme Google sends the person back to: the client id with its dot-separated fields in the
    /// reverse order, "com.googleusercontent.apps.<the rest>". Google's rule ("The reversed client ID is
    /// your client ID with the order of the dot-delimited fields reversed",
    /// developers.google.com/identity/sign-in/ios/start-integrating), which the Cloud console shows as
    /// the client's "iOS URL scheme". ios/SnapAndLog-Info.plist registers it (GoogleSignInTests reads it).
    public static var redirectScheme: String {
        clientID.split(separator: ".").reversed().joined(separator: ".")
    }

    /// The address Google sends the person back to: the scheme, then a path with a single slash, as
    /// Google's page for installed apps writes a custom scheme's redirect, and the path Google's own iOS
    /// library uses (`kBrowserCallbackPath` in GoogleSignIn-iOS's GIDSignIn.m).
    public static var redirectURI: String { "\(redirectScheme):\(callbackPath)" }
    public static let callbackPath = "/oauth2callback"

    /// Google's authorization endpoint, where its page is.
    public static let authorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth"
    /// Google's token endpoint, which gives the ID token for the code.
    public static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!

    /// One trip to Google's page: the PKCE code verifier (RFC 7636) and the `state` made for it, and the
    /// nonce's claim it asks Google to put in the ID token. Made afresh for each trip, never kept.
    public struct Flow: Equatable, Sendable {
        /// Sent only to Google's token endpoint, with the code: the code alone, caught on its way back to
        /// the app, cannot be exchanged.
        public let verifier: String
        /// Sent to Google's page, which hands it back unchanged: an answer with another `state` is not
        /// the answer to this trip.
        public let state: String
        /// `GoogleNonce.claim`.
        public let nonceClaim: String

        /// From 32 bytes for the verifier and 32 for the state, each written in base64url without
        /// padding: a verifier of 43 characters, the shortest RFC 7636 allows, with 256 bits in it.
        public init(nonceClaim: String, verifierBytes: [UInt8], stateBytes: [UInt8]) {
            precondition(verifierBytes.count == 32 && stateBytes.count == 32, "32 bytes each")
            self.nonceClaim = nonceClaim
            verifier = GoogleOAuth.base64URL(verifierBytes)
            state = GoogleOAuth.base64URL(stateBytes)
        }

        /// A new trip, from the system's random numbers: `SystemRandomNumberGenerator` "uses a
        /// cryptographically secure algorithm whenever possible" (Swift's documentation), the system's
        /// own on iOS.
        public static func random(nonceClaim: String) -> Flow {
            var generator = SystemRandomNumberGenerator()
            func bytes() -> [UInt8] { (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) } }
            return Flow(nonceClaim: nonceClaim, verifierBytes: bytes(), stateBytes: bytes())
        }

        /// `code_challenge`: the SHA-256 of the verifier, in base64url without padding (S256).
        public var challenge: String {
            GoogleOAuth.base64URL(SHA256Hex.digest(Array(verifier.utf8)))
        }

        /// Google's page, asked as the server asks it for the website (`authUrl` in server/google.js):
        /// the code flow, the scopes for who the person is, the nonce's claim, PKCE, and
        /// `prompt=select_account`, so a phone that is shared does not sign the wrong person in.
        public var authorizationURL: URL {
            let query: [(String, String)] = [
                ("client_id", GoogleOAuth.clientID),
                ("response_type", "code"),
                // No "email", as on the website: the app keeps no Google address, so it asks for none.
                ("scope", "openid profile"),
                ("redirect_uri", GoogleOAuth.redirectURI),
                ("state", state),
                ("nonce", nonceClaim),
                ("code_challenge", challenge),
                ("code_challenge_method", "S256"),
                ("prompt", "select_account"),
            ]
            return URL(string: GoogleOAuth.authorizationEndpoint + "?" + GoogleOAuth.formEncoded(query))!
        }

        /// The code in the address Google sent the person back to. Throws `GoogleSignInError.cancelled`
        /// when the person said no on Google's page (`error=access_denied`), and `failed` for anything
        /// else that is not a code for this trip: another `state`, another address, another error.
        public func code(from callback: URL) throws -> String {
            guard let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false),
                  parts.scheme?.lowercased() == GoogleOAuth.redirectScheme,
                  parts.path == GoogleOAuth.callbackPath
            else { throw GoogleSignInError.failed }
            let items = parts.queryItems ?? []
            func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
            guard value("state") == state else { throw GoogleSignInError.failed }
            if let error = value("error") {
                throw error == "access_denied" ? GoogleSignInError.cancelled : GoogleSignInError.failed
            }
            guard let code = value("code"), !code.isEmpty else { throw GoogleSignInError.failed }
            return code
        }

        /// The request that exchanges the code for the ID token, as Google's page for installed apps
        /// writes it: a form with the client id, the code, the verifier and the same redirect address, and
        /// no client secret, which an iOS client has not got.
        public func tokenRequest(code: String) -> URLRequest {
            var request = URLRequest(url: GoogleOAuth.tokenEndpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: APIRequest.defaultTimeout)
            request.httpMethod = "POST"
            request.httpShouldHandleCookies = false
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.httpBody = Data(GoogleOAuth.formEncoded([
                ("client_id", GoogleOAuth.clientID),
                ("code", code),
                ("code_verifier", verifier),
                ("grant_type", "authorization_code"),
                ("redirect_uri", GoogleOAuth.redirectURI),
            ]).utf8)
            return request
        }

        /// The ID token for the code, from Google's token endpoint through `transport`. The access token
        /// and anything else in the answer are not kept. Throws `GoogleSignInError`: `cancelled` when the
        /// task was, `failed` for no answer, a refusal, or an answer without an ID token.
        public func idToken(code: String, transport: any HTTPTransport) async throws -> String {
            let data: Data
            let response: HTTPURLResponse
            do {
                (data, response) = try await transport.send(tokenRequest(code: code))
            } catch is CancellationError {
                throw GoogleSignInError.cancelled
            } catch {
                throw GoogleSignInError.failed
            }
            return try GoogleOAuth.idToken(from: data, status: response.statusCode)
        }
    }

    /// The ID token in the token endpoint's answer: a success whose JSON has a non-empty `id_token`.
    public static func idToken(from data: Data, status: Int) throws -> String {
        guard (200..<300).contains(status),
              let answer = try? JSONDecoder().decode(TokenAnswer.self, from: data),
              let token = answer.idToken, !token.isEmpty
        else { throw GoogleSignInError.failed }
        return token
    }

    private struct TokenAnswer: Decodable {
        let idToken: String?
        enum CodingKeys: String, CodingKey { case idToken = "id_token" }
    }

    /// RFC 4648's base64url, without padding.
    static func base64URL(_ bytes: [UInt8]) -> String {
        Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// `name=value&...`, each written as JavaScript's `encodeURIComponent` writes it.
    static func formEncoded(_ pairs: [(String, String)]) -> String {
        pairs.map { "\(JS.encodeURIComponent($0.0))=\(JS.encodeURIComponent($0.1))" }.joined(separator: "&")
    }
}

/// Why a trip to Google gave no ID token.
public enum GoogleSignInError: Error, Equatable, Sendable {
    /// The person closed the sheet, or said no on Google's page: not an error, so nothing is said.
    case cancelled
    /// Anything else: no network to Google, an answer that is not for this trip, a code Google refused.
    case failed

    /// What a screen says for `failed`.
    public static let sentence = "Sign in with Google did not finish. Try again."
}

/// "Finish signing up" after a Sign in with Google (`viewSignup` in public/app.js, with its words): the
/// name, the invite code unless sign-up is open, and the two boxes. No password: a Google sign-in is never
/// asked for one.
public struct GoogleSignUpForm: Equatable, Sendable {
    /// Required, as the page's field is: the server makes up no name for a Google sign-up. Starts as the
    /// first name Google gave.
    public var name: String
    public var code = ""
    /// "I am 18 or older."
    public var adult = false
    /// The consent to the collection of health data, in `/api/config`'s words.
    public var consent = false

    public enum Field: Hashable, Sendable {
        case name, code
    }

    /// Starts with the name the server suggests (`GoogleSignUpPending.name`), cut as the field cuts it.
    public init(name: String) {
        self.name = AccountName.limited(name)
    }

    /// The invite code is asked for unless sign-up is open, as `askCode` in `viewSignup`.
    public static func asksForTheCode(_ config: Config) -> Bool {
        config.signup != .open
    }

    /// The field to put the cursor in instead of sending, as a browser does for an empty `required`
    /// field: the name, then the code when it is asked for. Nil when both are filled. A name of spaces
    /// alone is sent, as the page sends it, and the server refuses it in its own words ("That name shows
    /// as blank..."). The boxes are not checked here, as on the page.
    public func missing(askingForTheCode: Bool) -> Field? {
        if name.isEmpty { return .name }
        if askingForTheCode && code.isEmpty { return .code }
        return nil
    }

    /// What is said under an empty field `missing` names.
    public static func words(missing field: Field) -> String {
        switch field {
        case .name: MissingField.name
        case .code: MissingField.inviteCode
        }
    }

    /// The body, as `viewSignup` sends it: the name and the code as typed (the server cleans the name).
    public func body(signupToken: String, consentVersion: String, askingForTheCode: Bool) -> GoogleSignUpBody {
        GoogleSignUpBody(
            signupToken: signupToken, name: name, adult: adult, healthConsent: consent,
            consentVersion: consentVersion, familyCode: askingForTheCode ? code : nil
        )
    }

    /// The line above the form, in the page's words.
    public static func intro(email: String) -> String {
        email.isEmpty
            ? "You are signing up with your Google account. A few more things and you are in."
            : "You are signing up with your Google account (\(email)). A few more things and you are in."
    }

    /// Under the form, above "Back to sign-in": not on the page. Linking Google from Settings keeps an
    /// account made with a password, and signing up here would leave its meals behind.
    public static let existingAccount = "Already have an account with a password? This makes a new, empty account: go back, sign in with your name and password, and link Google in Settings instead."
}

/// What "Finish signing up" does with a refusal of POST /api/google/signup.
public enum GoogleSignUpRefusal: Equatable, Sendable {
    /// Show the server's words on the form, with everything typed kept: an unticked box, a wrong invite
    /// code, a name that shows as blank, the day's sign-ups full, the database full, no connection.
    case show(String)
    /// 409: a name taken, a Google account linked meanwhile, or the consent's wording changed since it
    /// was shown. Show the words, and fetch /api/config again: if the wording changed, the new words are
    /// shown and the box is unticked.
    case showAndCheckTheWording(String)
    /// 410: the half-finished sign-up ran out (15 minutes) or is gone. Back to the sign-in screen, the
    /// words under Google's button, to start again from it.
    case startAgain(String)
    /// Nothing: an answer thrown away, or a request cancelled.
    case nothing

    public static func from(_ error: any Error) -> GoogleSignUpRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        guard let failure = error as? APIError else { return .show(message) }
        if failure.status == 410 { return .startAgain(message) }
        if failure.kind == .conflict { return .showAndCheckTheWording(message) }
        return .show(message)
    }
}

/// Settings' "Signing in" card (`signInCard` in public/app.js, with its words, where the app's differ
/// said beside them): the ways into the account, the Apple and Google accounts linked, linking a Google
/// account, and unlinking it when the server says it can be (`User.canUnlinkGoogle`).
public enum SigningIn {
    public static let title = "Signing in"

    /// The ways in. The page says an Apple account signs in "in the iPhone app"; this is the app.
    public static func ways(_ user: User) -> String {
        if user.hasPassword { return "With your name and password." }
        if user.google != nil && user.apple != nil { return "With Google or Apple. This account has no password." }
        if user.apple != nil { return "With Apple only. This account has no password." }
        return "With Google only. This account has no password."
    }

    /// "Apple account linked: <address>", or nil when none is.
    public static func appleLine(_ user: User) -> String? {
        guard let apple = user.apple else { return nil }
        return apple.email.isEmpty ? "Apple account linked." : "Apple account linked: \(apple.email)"
    }

    /// "Google account linked." (the server sends no address for it; one would be shown), or nil when none
    /// is: the card then offers to link one.
    public static func googleLine(_ user: User) -> String? {
        guard let google = user.google else { return nil }
        return google.email.isEmpty ? "Google account linked." : "Google account linked: \(google.email)"
    }

    /// Under Unlink, for an account that Apple alone opens once Google is gone.
    public static func unlinkNote(_ user: User) -> String? {
        user.canUnlinkGoogle && user.apple != nil && !user.hasPassword
            ? "Once Google is unlinked, this account signs in only with Apple."
            : nil
    }

    public static let link = "Link a Google account"
    public static let unlink = "Unlink"
    /// The page's `AUTH_WORDS.linked`.
    public static let linked = "Your Google account is linked. You can sign in with it from now on."
    /// The page's notice after Unlink.
    public static let unlinked = "Your Google account is unlinked."
    /// Not on the page, which shows no Link button then: the server has Sign in with Google off for the
    /// app (no `GOOGLE_IOS_CLIENT_ID`), so the app's Google routes answer 404. Settings asks nothing when
    /// it appears, so it learns this only when Link is pressed.
    public static let notOnHere = "Sign in with Google is not on for this server, so a Google account cannot be linked from the app."

    /// What the card says when linking or unlinking was refused.
    public enum Refusal: Equatable, Sendable {
        /// Show the words under the button; the account is as it was.
        case show(String)
        /// 409: the account is not as the app last saw it (a Google account linked or unlinked on the
        /// website meanwhile), or the Google account opens another account. Show the words, and ask for
        /// the account again so the card shows what is linked now.
        case showAndCheckTheAccount(String)
        /// Nothing: the session ended (the app is already showing sign-in), or the answer was thrown away.
        case nothing
    }

    public static func refusal(for error: any Error) -> Refusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        guard let failure = error as? APIError else { return .show(message) }
        switch failure.kind {
        case .notSignedIn: return .nothing
        case .conflict: return .showAndCheckTheAccount(message)
        case .refused where failure.status == 404: return .show(notOnHere)
        default: return .show(message)
        }
    }
}
