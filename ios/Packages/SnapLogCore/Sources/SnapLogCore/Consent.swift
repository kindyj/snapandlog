/// "Before you go on" (issues #260 and #335): `viewConsent` in public/app.js, for an account whose newest
/// consent is not to the wording in force (`User.needsConsent`). It asks the two boxes sign-up asks, with
/// the consent in `/api/config`'s own words, and sends them with that wording's version to POST
/// /api/me/consent. Tested on Linux in ConsentTests.swift, on the server's own answers (ConsentAnswers).

/// The two boxes, and the consent shown beside the second, whose version is the one sent.
public struct ConsentForm: Equatable, Sendable {
    /// "I am 18 or older."
    public var adult = false
    /// The consent to the collection of health data, in `wording`'s words.
    public var consent = false
    /// The consent shown: `/api/config`'s, never words kept in the app.
    public private(set) var wording: Config.Consent

    public init(wording: Config.Consent) {
        self.wording = wording
    }

    /// The body, as `signupBoxesBody` in public/app.js sends it: each box as it is, so an unticked one is
    /// refused in the server's words, and the version of the words shown.
    public var body: ConsentBody {
        ConsentBody(adult: adult, healthConsent: consent, consentVersion: wording.version)
    }

    /// After a 409, the consent `/api/config` gives now. When it is not the one shown, it is shown instead
    /// and its box is unticked, to be read and ticked again; the 18-or-older box stays as it was. True
    /// when the wording changed.
    public mutating func show(_ fresh: Config.Consent) -> Bool {
        guard fresh != wording else { return false }
        wording = fresh
        consent = false
        return true
    }

    /// What a screen says once it has shown a new wording, in place of the server's 409, which says to
    /// reload the page. "Finish signing up" says it too.
    public static let newWording = "The wording of the health data consent has changed since this screen opened. Read it again, and tick the box if you agree."

    /// What a screen says when /api/config could not be fetched after a 409, so the app cannot tell
    /// whether the wording changed. True on both screens: on "Finish signing up" a 409 may instead be a
    /// name taken or an Apple account linked meanwhile, which pressing the button again then says.
    public static let wordingNotChecked = "The wording of the health data consent may have changed, and the app could not check it. Check your connection, then try again."

    /// What "Before you go on" and "Finish signing up" say after a 409 (`server`, its sentence) and a
    /// second fetch of /api/config. The server's sentence says to reload the page, which the app has
    /// not got, so it is said only when the wording shown is still the one in force: the 409 was then
    /// about something else, such as a name taken, and its sentence is true.
    public static func afterConflict(_ server: String, _ check: WordingCheck) -> String {
        switch check {
        case .changed: return newWording
        case .unchanged: return server
        case .failed: return wordingNotChecked
        }
    }
}

/// What fetching /api/config again after a 409 found (`ConsentForm.afterConflict`).
public enum WordingCheck: Equatable, Sendable {
    /// A new wording, now shown with its box unticked.
    case changed
    /// The wording shown is the one in force.
    case unchanged
    /// /api/config could not be fetched.
    case failed
}

/// The body of POST /api/me/consent (`ConsentForm.body`).
public struct ConsentBody: Encodable, Equatable, Sendable {
    public let adult: Bool
    public let healthConsent: Bool
    /// The version of `/api/config`'s consent shown beside the box.
    public let consentVersion: String

    public init(adult: Bool, healthConsent: Bool, consentVersion: String) {
        self.adult = adult
        self.healthConsent = healthConsent
        self.consentVersion = consentVersion
    }

    enum CodingKeys: String, CodingKey {
        case adult
        case healthConsent = "health_consent"
        case consentVersion = "consent_version"
    }
}

/// What "Before you go on" does with a refusal of POST /api/me/consent.
public enum ConsentRefusal: Equatable, Sendable {
    /// Show the server's words above the button, the boxes kept: a box not ticked, no connection.
    case show(String)
    /// 409: the consent's wording changed since it was shown. Fetch /api/config again: if the wording is
    /// new, it is shown and its box unticked (`ConsentForm.show`). What is said then is
    /// `ConsentForm.afterConflict`.
    case showAndCheckTheWording(String)
    /// Nothing: the session ended (the app is already showing sign-in), or the answer was thrown away.
    case nothing

    public static func from(_ error: any Error) -> ConsentRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        guard let failure = error as? APIError else { return .show(message) }
        switch failure.kind {
        case .notSignedIn: return .nothing
        case .conflict: return .showAndCheckTheWording(message)
        default: return .show(message)
        }
    }
}
