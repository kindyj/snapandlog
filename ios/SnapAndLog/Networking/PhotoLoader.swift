import CryptoKit
import Foundation
import os
import SnapLogCore
import SwiftUI

/// Meal photos from the server, with the session's token, kept in memory and on disk so a photo is
/// fetched once. The app makes one and hands it to its views as `\.photoLoader`.
///
/// - **Keyed by the tagged address** (`Photo.thumbURL`, `/api/meals/<id>/thumb?v=<tag>`). The tag is the
///   photo's own hash, so the address names one photo for good and its copy never goes stale; a meal's
///   id alone does not, since ids are given out again. An address without a tag is fetched every time
///   and kept nowhere, as the server answers it `no-cache`.
/// - **Through `APIClient`** (`sendForBody`), on the path every request takes: the request carries the
///   version and the token, a 401 ends the session, and an answer for an account the client has let go
///   of while it was out is thrown away (`StaleAnswer`), so it is never kept here.
/// - **On disk in Library/Caches/MealPhotos**, which iOS never backs up to iCloud or a computer, also
///   marked excluded from backup. iOS may empty it when the phone is short of space, never while the app
///   runs; a photo is then fetched again.
/// - **`clear()` empties both, at once:** `AppModel.forgetAccount()` calls it, so it runs at sign-out, when
///   a session ends, and when an account begins. The one exception is the check at launch that signs in
///   with the token an earlier launch kept: the photos on disk are then that account's own, and they stay
///   (docs/ios.md, "Photos").
actor PhotoLoader {
    private let client: APIClient
    private let folder: URL?
    private let memory = NSCache<NSString, NSData>()
    private var loading: [String: Task<Data, any Error>] = [:]
    /// How many times `clear()` has been called. Raised at once, from whatever thread calls it, so a
    /// photo asked for before it is kept nowhere, even if it arrives before the emptying has run.
    private nonisolated let clears = OSAllocatedUnfairLock(initialState: 0)
    /// The `clears` count the photos in memory and on disk were kept under.
    private var keptUnder = 0

    /// `folder` nil keeps photos in memory only.
    init(client: APIClient, folder: URL? = PhotoLoader.defaultFolder) {
        self.client = client
        self.folder = folder
        memory.totalCostLimit = 32 * 1024 * 1024
    }

    nonisolated static var defaultFolder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("MealPhotos", isDirectory: true)
    }

    /// The photo's JPEG. Throws what the client throws (`APIError`: a 404 is a meal with no photo, or a
    /// tag that is no longer its photo's; `StaleAnswer`), or `CancellationError` when `clear()` was called
    /// while it was on its way.
    func photo(at path: String) async throws -> Data {
        let asked = emptyIfCleared()
        let kept = path.contains("?v=")
        if kept, let data = memory.object(forKey: path as NSString) {
            return data as Data
        }
        if kept, let stored = location(of: path), let data = try? Data(contentsOf: stored) {
            memory.setObject(data as NSData, forKey: path as NSString, cost: data.count)
            return data
        }
        let task: Task<Data, any Error>
        if let running = loading[path] {
            task = running
        } else {
            let client = client
            task = Task { try await client.sendForBody(.get(path)) }
            loading[path] = task
        }
        let data: Data
        do {
            data = try await task.value
        } catch {
            if emptyIfCleared() == asked { loading[path] = nil }
            throw error
        }
        // Cleared while it was on its way: keep nothing, and hand it to nobody.
        guard emptyIfCleared() == asked else { throw CancellationError() }
        loading[path] = nil
        if kept { keep(data, for: path) }
        return data
    }

    /// Forgets every photo, in memory and on disk, and keeps none that was asked for before it. It takes
    /// effect when it returns: the count is raised at once, and whatever this loader does next empties
    /// memory and disk first. The emptying is also started here, for when nothing else is asked.
    nonisolated func clear() {
        clears.withLock { $0 += 1 }
        Task { await self.emptyIfCleared() }
    }

    /// Empties memory and disk, and drops the requests on their way, if `clear()` was called since they
    /// were last emptied. Gives the `clears` count.
    @discardableResult
    private func emptyIfCleared() -> Int {
        let now = clears.withLock { $0 }
        if now != keptUnder {
            keptUnder = now
            for task in loading.values { task.cancel() }
            loading = [:]
            memory.removeAllObjects()
            if let folder { try? FileManager.default.removeItem(at: folder) }
        }
        return now
    }

    private func keep(_ data: Data, for path: String) {
        memory.setObject(data as NSData, forKey: path as NSString, cost: data.count)
        guard let folder, let stored = location(of: path) else { return }
        do {
            if !FileManager.default.fileExists(atPath: folder.path) {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                var backup = URLResourceValues()
                backup.isExcludedFromBackup = true
                var marked = folder
                try marked.setResourceValues(backup)
            }
            try data.write(to: stored, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            // The photo is still in memory; on disk it is only a saving.
        }
    }

    /// The file a tagged address is kept in: its SHA-256 in hex, so no address can name a path.
    private func location(of path: String) -> URL? {
        let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return folder?.appendingPathComponent(name + ".jpg", isDirectory: false)
    }
}

/// The app's `PhotoLoader`, for `MealThumb`. Nil, the default, shows every photo as a placeholder.
nonisolated private struct PhotoLoaderKey: EnvironmentKey {
    static let defaultValue: PhotoLoader? = nil
}

extension EnvironmentValues {
    nonisolated var photoLoader: PhotoLoader? {
        get { self[PhotoLoaderKey.self] }
        set { self[PhotoLoaderKey.self] = newValue }
    }
}
