import Foundation
import Observation
import SnapLogCore

/// The downloads of Settings' "Your data" card (`DownloadsCard`, `AccountDownload`): the one under way, and
/// each file downloaded and not saved yet. The model holds it (`AppModel.downloads`), so a download goes on
/// while another tab is shown, and its file waits in the card.
///
/// - **One at a time.** The server sends one of each kind at a time, and refuses the second.
/// - **A file is offered only once it is whole** (`AccountDownload.isWhole`), under the server's name.
/// - **In tmp/AccountDownloads,** which iOS never backs up, from the first byte
///   (`URLSessionTransport.download`). A file goes once it is saved or shared (`finished`), when the same
///   download is made again, when the account is forgotten and at the next launch (`clear`, from
///   `AppModel`). A part of one goes when the download stops or fails, and at those same times.
///
/// Marked `@MainActor` though the app's code is on the main actor by default, because SnapAndLogTests
/// compiles this file too (AccountDownloadsTests) and that target has no such default.
@MainActor
@Observable
final class AccountDownloads {
    /// The download under way.
    private(set) var running: AccountDownload?
    /// The files downloaded and not saved yet.
    private(set) var ready: [AccountDownload: URL] = [:]
    /// Why the last download has no file.
    private(set) var failure: String?
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private var task: Task<URL, any Error>?

    /// `folder` is this object's alone: `clear()` removes it.
    init(api: APIClient, folder: URL = AccountDownloads.defaultFolder) {
        self.api = api
        self.folder = folder
    }

    nonisolated static var defaultFolder: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("AccountDownloads", isDirectory: true)
    }

    /// Downloads the file, and gives it back once it is whole and kept in `ready`. Nil when there is none:
    /// it failed (`failure` says why), it was stopped, or one is already under way.
    func fetch(_ download: AccountDownload) async -> URL? {
        guard running == nil else { return nil }
        running = download
        failure = nil
        removeAllButReady()
        // A folder for each, so the file can have the server's name whatever else is kept.
        let place = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let task = Task { [api] in try await Self.file(download, from: api, in: place) }
        self.task = task
        let result = await task.result
        // Stopped, or the account forgotten, while it was out: another may be under way by now.
        guard self.task == task else {
            Self.remove(place)
            return nil
        }
        self.task = nil
        running = nil
        switch result {
        case .success(let file):
            if let earlier = ready[download] { Self.remove(earlier.deletingLastPathComponent()) }
            ready[download] = file
            return file
        case .failure(let error):
            Self.remove(place)
            failure = download.refusal(error, now: Date()) {
                // `toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })`.
                $0.formatted(.dateTime.weekday(.abbreviated).hour().minute())
            }
            return nil
        }
    }

    /// Stops the download under way and keeps nothing of it.
    func stop() {
        task?.cancel()
        task = nil
        running = nil
    }

    /// The file was saved or shared: the app's copy goes.
    func finished(_ download: AccountDownload) {
        guard let file = ready.removeValue(forKey: download) else { return }
        Self.remove(file.deletingLastPathComponent())
    }

    /// Stops the download under way and removes every file.
    func clear() {
        stop()
        ready = [:]
        failure = nil
        Self.remove(folder)
    }

    /// Removes whatever is in the folder and is not a file offered: a part an earlier download left.
    private func removeAllButReady() {
        let kept = Set(ready.values.map { $0.deletingLastPathComponent().lastPathComponent })
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where !kept.contains(name) {
            Self.remove(folder.appendingPathComponent(name))
        }
    }

    /// Off the main actor: it reads and moves files.
    private nonisolated static func file(_ download: AccountDownload, from api: APIClient, in place: URL) async throws -> URL {
        do {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        } catch {
            throw DownloadFailure.notWritten
        }
        let arrived = place.appendingPathComponent("arrived", isDirectory: false)
        let name = try await api.download(download.request, to: arrived)
        let whole: Bool
        let file = place.appendingPathComponent(name, isDirectory: false)
        do {
            whole = try download.isWhole(arrived)
            if whole { try FileManager.default.moveItem(at: arrived, to: file) }
        } catch {
            throw DownloadFailure.notWritten
        }
        guard whole else { throw DownloadFailure.cutOff }
        return file
    }

    private nonisolated static func remove(_ place: URL) {
        try? FileManager.default.removeItem(at: place)
    }
}
