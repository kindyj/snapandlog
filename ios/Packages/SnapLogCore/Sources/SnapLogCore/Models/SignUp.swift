/// The bodies and answer of making an account with a password and of "Forgot password?" (#31, A1):
/// POST /api/register in server/account-routes.js and POST /api/password/forgot in
/// server/email-routes.js. Every key is named as the server spells it.

/// The body of POST /api/register (`PasswordSignUpForm.body`), as `viewAuth` in public/app.js sends it.
public struct PasswordSignUpBody: Encodable, Equatable, Sendable {
    /// As typed: the server cleans it (`accountName`).
    public let name: String
    public let password: String
    public let adult: Bool
    public let healthConsent: Bool
    /// The version of `/api/config`'s consent shown beside the box.
    public let consentVersion: String
    /// The invite code, left out when sign-up is open.
    public let familyCode: String?
    /// The address, trimmed; left out when none was typed or the server sends no email.
    public let email: String?

    public init(
        name: String, password: String, adult: Bool, healthConsent: Bool, consentVersion: String, familyCode: String?,
        email: String?
    ) {
        self.name = name
        self.password = password
        self.adult = adult
        self.healthConsent = healthConsent
        self.consentVersion = consentVersion
        self.familyCode = familyCode
        self.email = email
    }

    enum CodingKeys: String, CodingKey {
        case name, password, adult, familyCode, email
        case healthConsent = "health_consent"
        case consentVersion = "consent_version"
    }
}

/// What POST /api/register comes to (`APIClient.signUp`): `{user, email_sent?, token}`, the token kept
/// by the client and never handed on.
public struct PasswordSignedUp: Equatable, Sendable {
    public let user: User
    /// Whether the link that confirms the address was asked for: nil when no address was given, false
    /// when the asks for email were full (the address is kept, and Settings can send the link later).
    public let emailSent: Bool?

    public init(user: User, emailSent: Bool?) {
        self.user = user
        self.emailSent = emailSent
    }
}

/// The body of POST /api/password/forgot (`ForgotPassword.body`).
public struct ForgotPasswordBody: Encodable, Equatable, Sendable {
    public let email: String

    public init(email: String) {
        self.email = email
    }

    enum CodingKeys: String, CodingKey {
        case email
    }
}
