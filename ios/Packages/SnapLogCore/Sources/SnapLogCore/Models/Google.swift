/// The bodies and answers of Sign in with Google in the iPhone app (#351): the routes under "Sign in with
/// Google in the iPhone app" in docs/accounts-and-sign-in.md, `/api/google/*`, `/api/me/google*` and
/// `/api/me/delete/google*` in server/provider-routes.js. Every key is named as the server spells it.
/// The server makes and finishes a Google sign-up with the same code as an Apple one (`findPending`,
/// `finishSignup`), so these have the shapes of Apple's (Models/Apple.swift).

/// `{nonce, expires_in}`: POST /api/google/nonce for a sign-in, POST /api/me/google/nonce for linking,
/// and POST /api/me/delete/google/nonce for the sign-in that confirms deleting the account. A nonce
/// lasts 10 minutes and is spent by one sign-in; the app asks for a new one each time it opens Google's
/// page.
public struct GoogleNonce: Decodable, Equatable, Sendable {
    /// Opaque to the app. Sent back as it came, beside the ID token.
    public let nonce: String
    /// Seconds it lasts: 600.
    public let expiresIn: Int

    public init(nonce: String, expiresIn: Int) {
        self.nonce = nonce
        self.expiresIn = expiresIn
    }

    /// What the app asks Google to put in the ID token as its `nonce`, and so what the server expects
    /// there: the SHA-256 of the nonce in lower-case hex (`nonceHash` in server/google.js). A leaked ID
    /// token alone then lacks what must be sent beside it.
    public var claim: String { SHA256Hex.of(nonce) }

    enum CodingKeys: String, CodingKey {
        case nonce
        case expiresIn = "expires_in"
    }
}

/// `{id_token, nonce}`: the body of POST /api/google/signin, POST /api/me/google (linking) and POST
/// /api/me/delete/google (deleting).
public struct GoogleTokenBody: Encodable, Equatable, Sendable {
    /// The ID token Google gave the app for this sign-in (`GoogleOAuth.idToken`).
    public let idToken: String
    /// The nonce as the server gave it, not its claim.
    public let nonce: String

    public init(idToken: String, nonce: String) {
        self.idToken = idToken
        self.nonce = nonce
    }

    enum CodingKeys: String, CodingKey {
        case nonce
        case idToken = "id_token"
    }
}

/// `{needs_signup: true, signup_token, email, name, expires_in}`: POST /api/google/signin for a Google
/// account no account here has. The sign-up waits on the server for 15 minutes, found by `signupToken`.
public struct GoogleSignUpPending: Decodable, Equatable, Sendable {
    /// Sent back with the sign-up (POST /api/google/signup).
    public let signupToken: String
    /// Always "" from the server, which keeps no Google address; still sent for the apps that read it as
    /// text. `GoogleSignUpForm.intro` leaves an empty one out.
    public let email: String
    /// The first name Google gave, or "": the sign-up's suggested name.
    public let name: String
    public let expiresIn: Int

    public init(signupToken: String, email: String, name: String, expiresIn: Int) {
        self.signupToken = signupToken
        self.email = email
        self.name = name
        self.expiresIn = expiresIn
    }

    enum CodingKeys: String, CodingKey {
        case email, name
        case needsSignup = "needs_signup"
        case signupToken = "signup_token"
        case expiresIn = "expires_in"
    }

    /// Refuses any answer without `needs_signup: true`, so a sign-in's `{user, token}` is never read as one.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard try c.decode(Bool.self, forKey: .needsSignup) else {
            throw DecodingError.dataCorruptedError(forKey: .needsSignup, in: c, debugDescription: "needs_signup is not true")
        }
        signupToken = try c.decode(String.self, forKey: .signupToken)
        email = try c.decodeIfPresent(String.self, forKey: .email) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        expiresIn = try c.decodeIfPresent(Int.self, forKey: .expiresIn) ?? 0
    }
}

/// What POST /api/google/signin comes to (`APIClient.signInWithGoogle`).
public enum GoogleSignInResult: Equatable, Sendable {
    /// An account here has this Google account: signed in, as a password sign-in is.
    case signedIn(User)
    /// Nobody here has it: "Finish signing up" comes next.
    case needsSignUp(GoogleSignUpPending)
}

/// The body of POST /api/google/signup (`GoogleSignUpForm.body`).
public struct GoogleSignUpBody: Encodable, Equatable, Sendable {
    public let signupToken: String
    public let name: String
    public let adult: Bool
    public let healthConsent: Bool
    /// The version of `/api/config`'s consent shown beside the box.
    public let consentVersion: String
    /// The invite code, left out when sign-up is open.
    public let familyCode: String?

    public init(signupToken: String, name: String, adult: Bool, healthConsent: Bool, consentVersion: String, familyCode: String?) {
        self.signupToken = signupToken
        self.name = name
        self.adult = adult
        self.healthConsent = healthConsent
        self.consentVersion = consentVersion
        self.familyCode = familyCode
    }

    enum CodingKeys: String, CodingKey {
        case name, adult, familyCode
        case signupToken = "signup_token"
        case healthConsent = "health_consent"
        case consentVersion = "consent_version"
    }
}
