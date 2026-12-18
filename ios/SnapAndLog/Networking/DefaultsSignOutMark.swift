import Foundation
import SnapLogCore

/// The mark that keeps a sign-out the Keychain could not (`SignOutKeepingStore`): one flag in the app's
/// UserDefaults, set while the token in the Keychain is one the app let go of. It holds nothing of the
/// token itself, which is kept in the Keychain only.
nonisolated struct DefaultsSignOutMark: SignOutMark {
    static let key = "com.snapandlog.app.token-let-go"

    func isSet() -> Bool {
        UserDefaults.standard.bool(forKey: Self.key)
    }

    func set(_ on: Bool) {
        if on {
            UserDefaults.standard.set(true, forKey: Self.key)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.key)
        }
    }
}
