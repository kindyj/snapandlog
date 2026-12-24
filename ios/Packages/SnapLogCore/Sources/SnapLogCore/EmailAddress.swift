/// Settings' "Email address" card (C8): `emailCard` in public/app.js, with its words, for an
/// account with a password, and the routes of server/email-routes.js behind it: PUT and DELETE
/// /api/me/email, which take the password, and POST /api/me/email/resend. The link in the email opens
/// the website, which confirms the address. Tested on Linux in EmailAddressTests.swift.
public struct EmailAddressForm: Equatable, Sendable {
    /// The new address, kept to 254 as the field keeps it (`EmailField.limited`).
    public var email = ""
    public var password = ""

    public enum Field: Hashable, Sendable {
        case email, password
    }

    /// What holds "Add the address" or "Change the address" back, as Safari holds the page's form.
    public enum Hold: Equatable, Sendable {
        /// An empty `required` field: its `MissingField` sentence is said, and the cursor goes to it.
        case empty(Field)
        /// Not an address (`EmailField.notAnAddress`).
        case notAnAddress

        public var field: Field {
            switch self {
            case .empty(let field): field
            case .notAnAddress: .email
            }
        }

        /// What is said under the field.
        public var words: String {
            switch self {
            case .empty(.email): MissingField.email
            case .empty(.password): MissingField.yourPassword
            case .notAnAddress: EmailField.notAnAddress
            }
        }
    }

    public init() {}

    /// The address first, then the password. "Remove the address" is not held: the page's button sends
    /// whatever is in the password field, and the server refuses a wrong one, an empty one too.
    public func hold() -> Hold? {
        if EmailField.value(email).isEmpty { return .empty(.email) }
        if EmailField.mismatch(email) { return .notAnAddress }
        if password.isEmpty { return .empty(.password) }
        return nil
    }

    /// The body of PUT /api/me/email: the address trimmed, and the password as typed.
    public var changeBody: EmailChangeBody {
        EmailChangeBody(email: EmailField.sent(email), password: password)
    }

    /// The body of DELETE /api/me/email.
    public var removeBody: EmailRemoveBody {
        EmailRemoveBody(password: password)
    }
}

/// What the card shows and says, from the account and `/api/config`. `mail` is nil until the config has
/// answered: the card is then as on a server that sends email, which the live one does.
public enum EmailAddressCard {
    public static let title = "Email address"
    public static let none = "None."
    public static let resend = "Send the link again"
    public static let add = "Add the address"
    public static let change = "Change the address"
    public static let remove = "Remove the address"
    public static let password = "Your password, to confirm"
    /// Where the form would be, on a server that cannot send email.
    public static let mailOff = "Email is not set up on this server yet, so the address cannot be changed now."
    public static let removed = "The address is removed."

    /// Whether the card asks for /api/config: for an account with an address, to know whether the
    /// server can send to it, and for one the AI is refused, whose warning names Google only when the
    /// server links it. For any other account the card does not wait on it and sends nothing.
    public static func needsConfig(_ user: User) -> Bool {
        user.hasPassword && (user.email != nil || user.aiNeedsEmail)
    }

    /// The card is for an account with a password, and is not shown with no address on a server that
    /// cannot send email.
    public static func shown(_ user: User, mail: Bool?) -> Bool {
        user.hasPassword && (user.email != nil || mail != false)
    }

    /// The address waits for its link to be opened, on the website: the app asks for the account again
    /// to learn that it was (`EmailCardLoader`).
    public static func waitsForConfirmation(_ user: User) -> Bool {
        user.hasPassword && user.email?.confirmed == false
    }

    public static func offersResend(_ user: User, mail: Bool?) -> Bool {
        waitsForConfirmation(user) && mail != false
    }

    public static func fieldLabel(_ user: User) -> String {
        user.email == nil ? "Email address" : "A new email address"
    }

    /// The line under the title.
    public static func status(_ user: User) -> String {
        guard let email = user.email else { return none }
        guard email.confirmed else {
            return "\(email.address): not confirmed yet. Open the link we emailed to it; the link works for 24 hours."
        }
        return user.isAdmin
            ? "\(email.address): confirmed. Email reset is off for this account: if you forget your password, the host resets it."
            : "\(email.address): confirmed. If you forget your password, \"Forgot password?\" on the sign-in screen emails it a link."
    }

    /// What an account with no confirmed address is warned of (`noEmailWarning` in public/app.js), or
    /// nil: for a confirmed one, and while the words still wait for `/api/config`.
    public static func warning(_ user: User, config: Config?) -> String? {
        if user.email?.confirmed == true { return nil }
        if user.isAdmin {
            return "Without a confirmed email address, the host cannot bring back a forgotten password for this account."
        }
        guard user.aiNeedsEmail else { return "Without a confirmed email address, a forgotten password cannot be reset." }
        guard let config else { return nil }
        return "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used\(config.google ? " unless a Google account is linked" : "")."
    }

    /// Said once the address is added or changed, with the address as the server answered it.
    public static func changed(to address: String) -> String {
        "A link is on its way to \(address); it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder."
    }

    /// Said once the link is sent again.
    public static func resent(to address: String) -> String {
        "A new link is on its way to \(address); it can take a minute or two. At most 3 emails an hour go to one address."
    }
}

/// The body of PUT /api/me/email.
public struct EmailChangeBody: Encodable, Equatable, Sendable {
    public let email: String
    public let password: String

    public init(email: String, password: String) {
        self.email = email
        self.password = password
    }

    enum CodingKeys: String, CodingKey {
        case email, password
    }
}

/// The body of DELETE /api/me/email.
public struct EmailRemoveBody: Encodable, Equatable, Sendable {
    public let password: String

    public init(password: String) {
        self.password = password
    }

    enum CodingKeys: String, CodingKey {
        case password
    }
}

/// What the card does with a refusal of any of the three routes.
public enum EmailAddressRefusal: Equatable, Sendable {
    /// Show the server's words on the card, with what was typed kept: a domain that takes no mail, a
    /// wrong password, a cap with when to try again, email not set up, no connection.
    case show(String)
    /// 409: the account is not as the app last saw it (the address was confirmed on the website since,
    /// say). Show the words, and ask for the account again, so the card shows what it is now.
    case showAndCheckTheAccount(String)
    /// Nothing: the session ended (the app is already showing sign-in), or the answer was thrown away.
    case nothing

    public static func from(_ error: any Error) -> EmailAddressRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        switch (error as? APIError)?.kind {
        case .notSignedIn: return .nothing
        case .conflict: return .showAndCheckTheAccount(message)
        default: return .show(message)
        }
    }
}
