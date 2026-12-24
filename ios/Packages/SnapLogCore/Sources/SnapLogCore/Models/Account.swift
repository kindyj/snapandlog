/// The signed-in person as the server sends them: `publicUser` in server/app.js. It is the `user` of
/// GET /api/me, of signing in and up, and of every route that changes the account.
///
/// Each key is named in `CodingKeys` as the server spells it; the decoder has no key strategy
/// (docs/ios.md). A day is text, "YYYY-MM-DD", and a time is the server's text, kept as sent.
public struct User: Decodable, Equatable, Sendable {
    public let id: Int
    public let name: String
    public let role: Role
    /// The fixed daily goal, used whenever there is no calculated plan.
    public let calorieGoal: Int
    public let sex: String?
    public let birthYear: Int?
    public let heightIn: Double?
    public let activity: Double?
    public let pacePct: Double?
    public let goalWeightLb: Double?
    /// The person's own protein goal in grams, or nil when they chose none (the default is worked out).
    public let proteinGoalG: Int?
    public let goalDay: String?
    /// Set while the calculated plan is on.
    public let planStartDay: String?
    public let waistIn: Double?
    public let waistWeightLb: Double?
    public let shirtSize: String?
    public let shirtWeightLb: Double?
    /// False for an account that can only be reached through Google or Apple.
    public let hasPassword: Bool
    /// The linked Google account, or nil. Its email is always "": the server keeps no Google address.
    public let google: Google?
    /// The linked Apple account (issue #51), or nil, as it is from a server from before Sign in with Apple.
    public let apple: Apple?
    /// Whether Google can be unlinked now: a Google account is linked and another way in works on this
    /// server (`can_unlink_google`, `hasWayInBesidesGoogle` in server/app.js). Settings shows Unlink only
    /// then, so it never offers what the server refuses (#351).
    public var canUnlinkGoogle: Bool { canUnlinkGoogleSent ?? false }
    /// As sent; nil from a server from before it said, which never offered Unlink in the app.
    private let canUnlinkGoogleSent: Bool?
    /// The address the person gave for resetting the password (issue #5), or nil.
    public let email: Email?
    /// The newest of the person's consents to the collection of their health data (issue #260), or nil.
    public let healthConsent: HealthConsent?
    /// True until the person agrees to the wording in force: "Before you go on".
    public let needsConsent: Bool
    /// True while the AI is refused for want of a confirmed address or a linked Google account (issue #65).
    public let aiNeedsEmail: Bool
    /// The account's AI uses once the free AI program has started; nil for an admin, and for everyone before.
    public let ai: AIAllowance?

    public var isAdmin: Bool { role == .admin }

    /// "user" or "admin". Any other text is kept, not refused, so a role added later does not stop an
    /// older app from reading the account.
    public struct Role: RawRepresentable, Decodable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let user = Role(rawValue: "user")
        public static let admin = Role(rawValue: "admin")
    }

    public struct Google: Decodable, Equatable, Sendable {
        public let email: String
    }

    public struct Apple: Decodable, Equatable, Sendable {
        /// The address Apple gave, often its relay address (`...@privaterelay.appleid.com`), or "" when
        /// it gave none. Only shown: nothing is ever sent to it.
        public let email: String
    }

    public struct Email: Decodable, Equatable, Sendable {
        public let address: String
        /// True once the link mailed to it has been opened.
        public let confirmed: Bool
    }

    public struct HealthConsent: Decodable, Equatable, Sendable {
        /// When, as the server wrote it in UTC: "2026-12-08 13:47:35".
        public let at: String
        public let version: String
    }

    enum CodingKeys: String, CodingKey {
        case id, name, role, sex, activity, google, apple, email, ai
        case calorieGoal = "calorie_goal"
        case birthYear = "birth_year"
        case heightIn = "height_in"
        case pacePct = "pace_pct"
        case goalWeightLb = "goal_weight_lb"
        case proteinGoalG = "protein_goal_g"
        case goalDay = "goal_day"
        case planStartDay = "plan_start_day"
        case waistIn = "waist_in"
        case waistWeightLb = "waist_weight_lb"
        case shirtSize = "shirt_size"
        case shirtWeightLb = "shirt_weight_lb"
        case hasPassword = "has_password"
        case canUnlinkGoogleSent = "can_unlink_google"
        case healthConsent = "health_consent"
        case needsConsent = "needs_consent"
        case aiNeedsEmail = "ai_needs_email"
    }
}

/// The account's AI uses as the page shows them (issue #65): `aiAllowance` in server/app.js. The words
/// are the server's. `{date}` in them stands for `renewsAt`, or in the note for its `at`, written in the
/// phone's own time.
public struct AIAllowance: Decodable, Equatable, Sendable {
    public let per: Period
    public let allowed: Int
    public let used: Int
    public let left: Int
    /// When the uses come back, in UTC: "2027-01-01T00:00:00.000Z".
    public let renewsAt: String
    /// The month's shared budget is spent.
    public let sharedOut: Bool
    /// The budget cannot be read, so free uses are stopped for now.
    public let paused: Bool
    /// The title in Settings.
    public let heading: String
    /// Shown while uses are left.
    public let leftText: String
    /// Shown once none can be used now.
    public let outText: String
    /// A line for Settings, or nil.
    public let note: Note?
    /// A message to show once, until the person closes it (POST /api/me/ai-notice), or nil.
    public let notice: Notice?

    /// "day" for a seat holder, "month" for everyone else. Any other text is kept, as `User.Role` is.
    public struct Period: RawRepresentable, Decodable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let day = Period(rawValue: "day")
        public static let month = Period(rawValue: "month")
    }

    public struct Note: Decodable, Equatable, Sendable {
        public let text: String
        /// In UTC: "2027-01-07T13:47:38.000Z".
        public let at: String
    }

    public struct Notice: Decodable, Equatable, Sendable {
        public let text: String
    }

    enum CodingKeys: String, CodingKey {
        case per, allowed, used, left, paused, heading, note, notice
        case renewsAt = "renews_at"
        case sharedOut = "shared_out"
        case leftText = "left_text"
        case outText = "out_text"
    }
}

/// `{ user }`: the answer of GET /api/me, and of the routes that change the account.
public struct UserAnswer: Decodable, Equatable, Sendable {
    public let user: User
}

/// The answer to signing in or up from the app (issue #281): POST /api/login and POST /api/register in
/// server/account-routes.js, from Sign in with Apple, POST /api/apple/signin and POST /api/apple/signup
/// (#51), and from Sign in with Google, POST /api/google/signin and POST /api/google/signup (#351), in
/// server/provider-routes.js.
/// The client reads it and keeps the token itself (`APIClient.signIn`); no screen sees it.
public struct SignedIn: Decodable, Equatable, Sendable {
    public let user: User
    /// The session's token: 43 characters of base64url.
    public let token: String
    /// Only after a sign-up that gave an email address: whether the email that confirms it was sent.
    public let emailSent: Bool?

    enum CodingKeys: String, CodingKey {
        case user, token
        case emailSent = "email_sent"
    }
}
