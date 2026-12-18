import UIKit

/// Runs `work` with iOS asked to keep the app running until it ends, should the person switch apps or
/// lock the phone meanwhile: a background task (`UIApplication.beginBackgroundTask(withName:
/// expirationHandler:)`), begun before `work` starts and ended when it ends, whichever way.
///
/// For a request whose answer would be costly to lose: an estimate, which spends an AI use, and a save
/// or a delete, which tried again could save a meal twice. Without it iOS suspends the app a few seconds
/// after it leaves the screen, and a request still out then is usually lost.
///
/// What it does not promise (docs/ios.md, "Switching apps while a request is out"): iOS gives about 30
/// seconds in all on current systems, guarantees none, and may end it sooner; an AI call can take two
/// minutes. When the time is up the task is ended, the app is suspended, and the request may then fail
/// as "No connection to the server.", though the server may have answered it.
@MainActor
func withTimeInTheBackground<T>(_ name: String, _ work: @MainActor () async throws -> T) async rethrows -> T {
    let time = BackgroundTime(name)
    defer { time.end() }
    return try await work()
}

/// One background task, ended once: by `end()`, or by iOS's own call when the time is up, which Apple
/// says must end it too, or the app is killed.
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String) {
        // The handler runs on the main thread (its type says `@MainActor`), as this does, so the two
        // never run at once.
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            self?.end()
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
