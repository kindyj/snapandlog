/// The rules of Sign in with Apple's screens that need no screen (issue #51): the name suggested from
/// Apple's, the account name's length, the sign-up form, what each refusal leads to, and how an account
/// is deleted. Tested on Linux in AppleSignInTests.swift; the answers are the server's own (AppleAnswers).

/// An account's name as the server takes it: `accountName` in server/app-helpers.js (trimmed, at most 30, and
/// showing something: #277).
public enum AccountName {
    /// `NAME_MAX` in server/app-helpers.js, counted as JavaScript counts a string's length: UTF-16 code units.
    public static let maxLength = 30

    /// What a name field keeps of what is typed or pasted: at most `maxLength` UTF-16 code units, cut at
    /// the end of a whole character, as the page's `maxlength="30"` stops a browser at 30.
    public static func limited(_ text: String) -> String {
        var kept = text
        while kept.utf16.count > maxLength { kept.removeLast() }
        return kept
    }

    /// True when the name is nothing but white space, as JavaScript's `trim()` sees it. Typed in Settings
    /// (`AccountRename`), the server refuses it ("That name shows as blank..."), as it does a name of
    /// invisible characters, which this does not catch, so nothing is sent: the cursor goes to it. At an
    /// Apple sign-up it is a name left empty, which the server makes up (`nameLeftEmpty`, #336).
    public static func isEmpty(_ name: String) -> Bool {
        JS.trim(name).isEmpty
    }
}

/// The name Apple gives the app.
public enum AppleName {
    /// The name to send with the sign-in (`AppleSignInBody.name`), which the server suggests at sign-up:
    /// the given name Apple handed over, trimmed (the server cleans it further at sign-up, `accountName`) and cut to 30 at a whole
    /// character, so the server's own cut (`slice(0, 30)`, which counts UTF-16 code units) never splits
    /// one. Nil when Apple gave none, which it does after the first authorization for this app.
    public static func suggestion(givenName: String?) -> String? {
        guard let givenName else { return nil }
        let name = AccountName.limited(JS.trim(givenName))
        // A cut can leave white space at the end, which the server would trim.
        let trimmed = JS.trim(name)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// The sign-up form after Sign in with Apple (`viewSignup` in public/app.js, which Google's sign-up uses):
/// the name, the invite code unless sign-up is open, and the two boxes. No password: an Apple sign-in is
/// never asked for one.
public struct AppleSignUpForm: Equatable, Sendable {
    /// May be left empty (#336, Josh 2026-12-09): the server then makes one up, "Member" and random
    /// digits, such as "Member 4821", which Settings can change. Apple gives the app a
    /// name only at the first sign-in to it, so a required name would stop anyone who signed in before,
    /// an App Review tester among them; developers report rejections under guideline 4.0 for asking for
    /// a name after Sign in with Apple (#336).
    public var name: String
    public var code = ""
    /// "I am 18 or older."
    public var adult = false
    /// The consent to the collection of health data, in `/api/config`'s words.
    public var consent = false

    public enum Field: Hashable, Sendable {
        case name, code
    }

    /// Starts with the name the server suggests (`AppleSignUpPending.name`), cut as the field cuts it.
    public init(name: String) {
        self.name = AccountName.limited(name)
    }

    /// The invite code is asked for unless sign-up is open, as `askCode` in `viewSignup`.
    public static func asksForTheCode(_ config: Config) -> Bool {
        config.signup != .open
    }

    /// The field to put the cursor in instead of sending, as a browser does for an empty `required`
    /// field: the code, when it is asked for. Nil when it is filled. The name is not required (#336). The
    /// boxes are not checked here: the server's refusal of an unticked box says what to do in a plain
    /// sentence, and it costs nothing.
    public func missing(askingForTheCode: Bool) -> Field? {
        if askingForTheCode && code.isEmpty { return .code }
        return nil
    }

    /// What is said under an empty field `missing` names. Only the code is ever missing here.
    public static func words(missing field: Field) -> String {
        switch field {
        case .name: MissingField.name
        case .code: MissingField.inviteCode
        }
    }

    /// The body, as `viewSignup` sends it: the name and the code as typed (the server cleans the name, `accountName`, and may store it differently). A name left empty is sent as typed, and the server makes one up.
    public func body(signupToken: String, consentVersion: String, askingForTheCode: Bool) -> AppleSignUpBody {
        AppleSignUpBody(
            signupToken: signupToken, name: name, adult: adult, healthConsent: consent,
            consentVersion: consentVersion, familyCode: askingForTheCode ? code : nil
        )
    }
}

/// What the sign-up screen does with a refusal of POST /api/apple/signup.
public enum AppleSignUpRefusal: Equatable, Sendable {
    /// Show the server's words on the form, with everything typed kept: an unticked box, a wrong invite
    /// code, the day's sign-ups full, the database full, no connection.
    case show(String)
    /// 409: a name taken, an Apple account linked meanwhile, or the consent's wording changed since it
    /// was shown. Show the words, and fetch /api/config again: if the wording changed, the new words are
    /// shown and the box is unticked.
    case showAndCheckTheWording(String)
    /// 410: the half-finished sign-up ran out (15 minutes) or is gone. Back to the sign-in screen, the
    /// words under the Apple button, to start again from it.
    case startAgain(String)
    /// Nothing: an answer thrown away, or a request cancelled.
    case nothing

    public static func from(_ error: any Error) -> AppleSignUpRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        guard let failure = error as? APIError else { return .show(message) }
        if failure.status == 410 { return .startAgain(message) }
        if failure.kind == .conflict { return .showAndCheckTheWording(message) }
        return .show(message)
    }
}

/// Deleting the account, from Settings or from "Update the app".
public enum AccountDeletion {
    /// How the account confirms it is its owner.
    public enum Way: Equatable, Sendable {
        /// An admin cannot be deleted from the app or the page (the host takes the id off
        /// `ADMIN_USER_IDS` first).
        case admin
        /// The account's password, with DELETE /api/me.
        case password
        /// A fresh Sign in with Apple to the linked Apple account, with POST /api/me/delete/apple.
        case apple
        /// A fresh Sign in with Google to the linked Google account, with POST /api/me/delete/google (#351).
        case google
    }

    /// The way the server takes for this account: a password whenever it has one, else Apple when it is
    /// linked, else Google. An account with both and no password could take either; Apple's is kept, as
    /// before the app had Google.
    public static func way(for user: User) -> Way {
        if user.isAdmin { return .admin }
        if user.hasPassword { return .password }
        if user.apple != nil { return .apple }
        return .google
    }

    /// The ways the card offers. One when the account is known. Every one an account can have when it is
    /// not (`user` is nil), as on "Update the app" after a launch: the server refuses an app too old
    /// everything but leaving, GET /api/me included, so the app cannot learn how the account signs in.
    /// The person chooses, and the server's refusal of a wrong choice names the right one or says what
    /// the account has not got.
    public static func ways(for user: User?) -> [Way] {
        guard let user else { return [.password, .apple, .google] }
        return [way(for: user)]
    }

    /// Above the buttons when there is more than one way. The server takes Apple or Google only from an
    /// account with no password.
    public static let chooseAWay = "Confirm that it is you. If your account has a password, use that. If it has none, use Apple or Google, whichever you sign in with."

    /// A way's button when it is one of several.
    public static func choice(_ way: Way) -> String {
        switch way {
        case .password: "Delete with my password…"
        case .apple: "Delete with Apple…"
        case .google: "Delete with Google…"
        case .admin: "Delete my account…"
        }
    }

    /// What the card says when deleting was refused.
    public enum Refusal: Equatable, Sendable {
        /// Show the server's words under the button; the account is as it was.
        case show(String)
        /// 409: the account is not as the app last saw it (a password added on the website, Apple or
        /// Google not linked, an admin). Show the words, and ask for the account again so the card offers
        /// the way that works.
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
        default: return .show(message)
        }
    }

    /// What the sign-in screen says once the account is gone: `AUTH_WORDS.deleted` in public/app.js.
    public static let goodbye = "Your account was deleted, with everything in it."
    /// The same when the server had nothing to tell Apple with (`AccountDeleted.appleByHand`):
    /// `AUTH_WORDS.deletedapple`.
    public static let goodbyeAppleByHand = goodbye + " To take Snap and Log off your Apple Account too, open the Settings app on your iPhone, tap your name, then Sign in with Apple, then Snap and Log, then Delete."
}
