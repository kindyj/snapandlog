/// The bodies and answers of Sign in with Apple and of deleting an account (issue #51): the routes under
/// "Sign in with Apple" in docs/accounts-and-sign-in.md, `/api/apple/*` and `/api/me/delete/apple*` in
/// server/provider-routes.js, and `DELETE /api/me` in server/account-routes.js. Every key is named as the server spells it.

/// `{nonce, expires_in}`: POST /api/apple/nonce, for a sign-in, and POST /api/me/delete/apple/nonce,
/// for the sign-in that confirms deleting the account. A nonce lasts 10 minutes and is spent by one
/// sign-in; the app asks for a new one each time it shows Apple's sheet.
public struct AppleNonce: Decodable, Equatable, Sendable {
    /// Opaque to the app. Sent back as it came, beside the identity token.
    public let nonce: String
    /// Seconds it lasts: 600.
    public let expiresIn: Int

    public init(nonce: String, expiresIn: Int) {
        self.nonce = nonce
        self.expiresIn = expiresIn
    }

    /// What Apple's request carries as its nonce (`ASAuthorizationAppleIDRequest.nonce`), and so what the
    /// identity token's `nonce` claim holds: the SHA-256 of the nonce in lower-case hex, `nonceClaim` in
    /// server/apple.js. A leaked identity token alone then lacks what must be sent beside it.
    public var claim: String { SHA256Hex.of(nonce) }

    enum CodingKeys: String, CodingKey {
        case nonce
        case expiresIn = "expires_in"
    }
}

/// The body of POST /api/apple/signin.
public struct AppleSignInBody: Encodable, Equatable, Sendable {
    /// The credential's `identityToken`, as UTF-8 text.
    public let identityToken: String
    /// The nonce as the server gave it, not its claim.
    public let nonce: String
    /// The given name Apple hands the app at the first authorization only (`AppleName.suggestion`); the
    /// server uses it only as the sign-up's suggested name. Left out when there is none.
    public let name: String?
    /// The credential's `authorizationCode`, as UTF-8 text, which the server trades with Apple for the
    /// token it revokes when the account is deleted. Left out when Apple gave none.
    public let authorizationCode: String?

    public init(identityToken: String, nonce: String, name: String?, authorizationCode: String?) {
        self.identityToken = identityToken
        self.nonce = nonce
        self.name = name
        self.authorizationCode = authorizationCode
    }

    enum CodingKeys: String, CodingKey {
        case nonce, name
        case identityToken = "identity_token"
        case authorizationCode = "authorization_code"
    }
}

/// `{needs_signup: true, signup_token, email, name, expires_in}`: POST /api/apple/signin for an Apple
/// account no account here has. The sign-up waits on the server for 15 minutes, found by `signupToken`.
public struct AppleSignUpPending: Decodable, Equatable, Sendable {
    /// Sent back with the sign-up (POST /api/apple/signup).
    public let signupToken: String
    /// The address Apple gave, often its relay address, or "" when it gave none. Shown, never asked for.
    public let email: String
    /// The name sent with the sign-in, trimmed and cut to 30, or "": the sign-up's suggested name.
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

/// What POST /api/apple/signin comes to (`APIClient.signInWithApple`).
public enum AppleSignInResult: Equatable, Sendable {
    /// An account here has this Apple account: signed in, as a password sign-in is.
    case signedIn(User)
    /// Nobody here has it: the sign-up screen comes next.
    case needsSignUp(AppleSignUpPending)
}

/// The body of POST /api/apple/signup (`AppleSignUpForm.body`).
public struct AppleSignUpBody: Encodable, Equatable, Sendable {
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

/// The body of POST /api/me/delete/apple: the sign-in that confirms deleting the account.
public struct AppleDeleteBody: Encodable, Equatable, Sendable {
    public let identityToken: String
    /// The nonce from POST /api/me/delete/apple/nonce, as it came.
    public let nonce: String
    /// This sign-in's `authorizationCode`, with which the server tells Apple the account is gone. Left
    /// out when Apple gave none.
    public let authorizationCode: String?

    public init(identityToken: String, nonce: String, authorizationCode: String?) {
        self.identityToken = identityToken
        self.nonce = nonce
        self.authorizationCode = authorizationCode
    }

    enum CodingKeys: String, CodingKey {
        case nonce
        case identityToken = "identity_token"
        case authorizationCode = "authorization_code"
    }
}

/// `{ok: true, apple_by_hand?: true}`: what every way of deleting the account answers once it is gone.
public struct AccountDeleted: Decodable, Equatable, Sendable {
    /// The account had an Apple account linked and the server had nothing to tell Apple with, so the person
    /// is told how to take the app off their Apple Account (`AccountDeletion.goodbyeAppleByHand`).
    public let appleByHand: Bool

    public init(appleByHand: Bool) {
        self.appleByHand = appleByHand
    }

    enum CodingKeys: String, CodingKey {
        case appleByHand = "apple_by_hand"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        appleByHand = try c.decodeIfPresent(Bool.self, forKey: .appleByHand) ?? false
    }
}

/// The body of DELETE /api/me, which deletes an account that has a password.
public struct PasswordBody: Encodable, Equatable, Sendable {
    public let password: String

    public init(password: String) {
        self.password = password
    }

    enum CodingKeys: String, CodingKey {
        case password
    }
}
