#if DEBUG
import Foundation
import SnapLogCore
import Synchronization

/// A Debug build's token store when the launch environment has SNAPLOG_TOKEN (`APIClient.live()`): the
/// token is kept in memory for this launch only, starting with that token, or with none when it is "".
/// The Keychain is neither read nor written, so a UI test's token never outlives its launch and never
/// replaces a real sign-in on the device. Not in a Release build.
///
/// Its token is new to each launch (`outlivesTheLaunch` is false), so the check at launch empties the
/// photos on disk, and each UI test starts with none, whatever the test before it fetched.
nonisolated final class LaunchTokenStore: TokenStore {
    private let kept: Mutex<String?>

    init(_ token: String?) {
        kept = Mutex(token)
    }

    var outlivesTheLaunch: Bool { false }

    func load() -> String? {
        kept.withLock { $0 }
    }

    func save(_ token: String?) throws {
        kept.withLock { $0 = token }
    }
}
#endif
