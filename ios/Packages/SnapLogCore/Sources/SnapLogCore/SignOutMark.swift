/// A mark kept outside the token store that says the token in it was let go of: the app's is a flag
/// in UserDefaults (`DefaultsSignOutMark`). It holds nothing of the token.
public protocol SignOutMark: Sendable {
    func isSet() -> Bool
    func set(_ on: Bool)
}

/// A token store that keeps a sign-out even when the store under it cannot remove the token.
///
/// Without it, a token the Keychain refused to remove at sign-out was read back at the next launch,
/// and that launch was signed in again whenever the logout had not reached the server either (no
/// connection at the time). So when the store under it refuses any change, the mark is set, and while
/// it is set the next launch reads no token: it tries the removal again and starts signed out. A
/// change the store takes clears the mark.
public struct SignOutKeepingStore: TokenStore {
    private let tokens: any TokenStore
    private let mark: any SignOutMark

    public init(tokens: any TokenStore, mark: any SignOutMark) {
        self.tokens = tokens
        self.mark = mark
    }

    public func load() -> String? {
        guard mark.isSet() else { return tokens.load() }
        if (try? tokens.save(nil)) != nil { mark.set(false) }
        return nil
    }

    public func save(_ token: String?) throws {
        do {
            try tokens.save(token)
        } catch {
            mark.set(true)
            throw error
        }
        mark.set(false)
    }
}
