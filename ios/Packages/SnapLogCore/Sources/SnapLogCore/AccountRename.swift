/// Changing the account's name in Settings (#336): PUT /api/me/name in server/account-routes.js, and `nameCard` in
/// public/app.js, which the app's card follows. The server holds a new name to what a name at sign-up is
/// held to (`accountName`, free, and a taken name counted against the visitor), and the account may try
/// 3 new names a UTC day (`renamesPerDay`; the fourth is a 429, shown as any refusal is). An account
/// with a password confirms with it, as for its email address: the name is half of its sign-in, which
/// takes the new name from then on. Tested on Linux in AccountRenameTests.swift.
public struct AccountRenameForm: Equatable, Sendable {
    /// The new name, kept to 30 as the field keeps it (`AccountName.limited`).
    public var name = ""
    public var password = ""

    public enum Field: Hashable, Sendable {
        case name, password
    }

    public init() {}

    /// Whether the account confirms with its password: whenever it has one, as the server asks.
    public static func asksForThePassword(_ user: User) -> Bool {
        user.hasPassword
    }

    /// The field to put the cursor in instead of sending, as a browser does for an empty `required`
    /// field: the name (white space only counts as empty), then the password when it is asked for.
    public func missing(askingForThePassword: Bool) -> Field? {
        if AccountName.isEmpty(name) { return .name }
        if askingForThePassword && password.isEmpty { return .password }
        return nil
    }

    /// What is said under an empty field `missing` names.
    public static func words(missing field: Field) -> String {
        switch field {
        case .name: MissingField.name
        case .password: MissingField.yourPassword
        }
    }

    /// The body, as `nameCard` sends it: the name as typed (the server cleans it, `accountName`), and the
    /// password only for an account that has one.
    public func body(askingForThePassword: Bool) -> AccountRenameBody {
        AccountRenameBody(name: name, password: askingForThePassword ? password : nil)
    }

    /// What the card says once the name is changed, as `nameCard` says it.
    public static func done(_ user: User) -> String {
        user.hasPassword ? "Your name is now \(user.name). Sign in with it from now on." : "Your name is now \(user.name)."
    }
}

/// The body of PUT /api/me/name: `{name, password}`, the password left out for an account with none.
public struct AccountRenameBody: Encodable, Equatable, Sendable {
    public let name: String
    public let password: String?

    public init(name: String, password: String?) {
        self.name = name
        self.password = password
    }

    enum CodingKeys: String, CodingKey {
        case name, password
    }
}

/// What the card does with a refusal of PUT /api/me/name.
public enum AccountRenameRefusal: Equatable, Sendable {
    /// Show the server's words on the card, with what was typed kept: a name taken or blank or too long,
    /// a wrong password, too many tries, no connection.
    case show(String)
    /// Nothing: the session ended (the app is already showing sign-in), or the answer was thrown away.
    case nothing

    public static func from(_ error: any Error) -> AccountRenameRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        if let failure = error as? APIError, failure.kind == .notSignedIn { return .nothing }
        return .show(message)
    }
}
