/// What the sign-in screen needs before anyone has signed in: GET /api/config in server/app.js.
public struct Config: Decodable, Equatable, Sendable {
    /// Google sign-in is set up on this server for the website.
    public let google: Bool
    /// Sign in with Google is on for the iPhone app (`GOOGLE_IOS_CLIENT_ID`, #351): the sign-in screen
    /// shows its button. False when the server does not say, as one from before it does not.
    public let googleApp: Bool
    /// Sign in with Apple is set up on this server (`APPLE_CLIENT_ID`, issue #51): the sign-in screen
    /// shows its button. False when the server does not say, as one from before it does not.
    public let apple: Bool
    /// This server can send email: an address may be given at sign-up, and "Forgot password" works.
    public let mail: Bool
    public let signup: SignupMode
    /// The consent to the collection of health data that sign-up asks for (issue #260).
    public let consent: Consent

    /// "open" (anyone, no invite code), "invite" (the invite code is asked for) or "closed". Any other
    /// text is kept, not refused, so a mode added later does not stop an older app from signing in.
    public struct SignupMode: RawRepresentable, Decodable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let open = SignupMode(rawValue: "open")
        public static let invite = SignupMode(rawValue: "invite")
        public static let closed = SignupMode(rawValue: "closed")
    }

    /// `HEALTH_CONSENT` in server/app.js. Show this text, never a copy kept in the app, and send its
    /// `version` back as `consent_version`: the server refuses another version with 409.
    public struct Consent: Decodable, Equatable, Sendable {
        public let version: String
        public let text: String
    }

    enum CodingKeys: String, CodingKey {
        case google, apple, mail, signup, consent
        case googleApp = "google_app"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        google = try c.decode(Bool.self, forKey: .google)
        googleApp = try c.decodeIfPresent(Bool.self, forKey: .googleApp) ?? false
        apple = try c.decodeIfPresent(Bool.self, forKey: .apple) ?? false
        mail = try c.decode(Bool.self, forKey: .mail)
        signup = try c.decode(SignupMode.self, forKey: .signup)
        consent = try c.decode(Consent.self, forKey: .consent)
    }
}
