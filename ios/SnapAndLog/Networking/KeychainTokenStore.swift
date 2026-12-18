import Foundation
import Security
import SnapLogCore

/// The session's token in the Keychain, on this device only (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`,
/// not synchronizable): never synchronized to iCloud and never moved to another device from a backup,
/// so nothing of the account's goes to iCloud (App Review Guideline 5.1.3(ii)). It can be read once the
/// phone has been unlocked after starting, so a request made in the background still signs in.
nonisolated struct KeychainTokenStore: TokenStore {
    func load() -> String? {
        var query = Self.item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Deletes the item and, for a token, adds it again, so it always has this accessibility.
    func save(_ token: String?) throws {
        let deleted = SecItemDelete(Self.item as CFDictionary)
        guard deleted == errSecSuccess || deleted == errSecItemNotFound else { throw KeychainError(status: deleted) }
        guard let token else { return }
        var item = Self.item
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(item as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError(status: added) }
    }

    /// The one item: a generic password under the app's own service name.
    private static var item: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.snapandlog.app.session",
            kSecAttrAccount as String: "token",
            kSecAttrSynchronizable as String: false,
        ]
    }
}

/// A Keychain call that failed, with its OSStatus (`SecCopyErrorMessageString` says what it means).
nonisolated struct KeychainError: Error {
    let status: OSStatus
}
