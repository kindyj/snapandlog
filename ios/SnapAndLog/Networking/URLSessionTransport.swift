import Foundation
import SnapLogCore

/// The real network call: the one part of the API client that is not tested on Linux (docs/ios.md).
nonisolated struct URLSessionTransport: HTTPTransport {
    let session: URLSession

    /// A session that keeps nothing between requests: no cookies (the server reads none from the app
    /// and sets none for it), no cache (every API answer is `no-store`), no credentials. It follows no
    /// redirect (`RedirectRefusal`).
    ///
    /// Its wait is the short one, `APIRequest.defaultTimeout`, and an AI call's request carries the long
    /// one (`APIRequest.timeout`). URLSession "treats 60.0 as the default value" of a request's wait and
    /// uses the session's instead (developer.apple.com/forums/thread/43311), so a longer wait here
    /// would also be every request's.
    static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = APIRequest.defaultTimeout
        return URLSession(configuration: configuration, delegate: RedirectRefusal(), delegateQueue: nil)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    /// A data task whose body is written to `file` piece by piece as it comes (`FileReceiver`), so it is
    /// never held in memory. Not a download task: that writes to a file of the system's own in tmp until the
    /// body is complete, and leaves it there when the connection is lost or the task is cancelled. `file` is there from before
    /// the request goes out, and is the caller's to remove, whole or not.
    ///
    /// Throws `DownloadFailure.notWritten` when the phone could not write the file, and `.cutOff` when the
    /// server had begun to send one and the connection was lost.
    func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse {
        let receiver = try FileReceiver(file)
        let task = session.dataTask(with: request)
        task.delegate = receiver
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiting in
                receiver.whenDone(waiting)
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }
}

/// Writes one task's body to a file as it comes, and gives the answer once all of it is there.
///
/// The session calls its delegates one at a time, on a serial queue, so `handle` and `full` are touched by
/// one call at a time. `lock` is for the two that can meet: the task's end and `whenDone`.
nonisolated private final class FileReceiver: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let handle: FileHandle
    /// A piece could not be written, and the task was cancelled for it.
    private var full = false
    private let lock = NSLock()
    private var waiting: CheckedContinuation<HTTPURLResponse, any Error>?
    private var outcome: Result<HTTPURLResponse, any Error>?

    /// Makes the file.
    init(_ file: URL) throws {
        guard FileManager.default.createFile(atPath: file.path, contents: nil),
              let handle = try? FileHandle(forWritingTo: file)
        else { throw DownloadFailure.notWritten }
        self.handle = handle
    }

    func whenDone(_ waiting: CheckedContinuation<HTTPURLResponse, any Error>) {
        let already = lock.withLock {
            if outcome == nil { self.waiting = waiting }
            return outcome
        }
        if let already { waiting.resume(with: already) }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !full else { return }
        do {
            try handle.write(contentsOf: data)
        } catch {
            full = true
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        do { try handle.close() } catch { full = true }
        let result = Result { try answer(task.response as? HTTPURLResponse, error) }
        let waiting = lock.withLock {
            outcome = result
            defer { self.waiting = nil }
            return self.waiting
        }
        waiting?.resume(with: result)
    }

    /// As `RedirectRefusal`, which a task with a delegate of its own may not ask.
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }

    private func answer(_ response: HTTPURLResponse?, _ error: (any Error)?) throws -> HTTPURLResponse {
        if full { throw DownloadFailure.notWritten }
        if let error {
            if (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw response.map(AccountDownload.isFile) == true ? DownloadFailure.cutOff : error
        }
        guard let response else { throw URLError(.badServerResponse) }
        return response
    }
}

/// Refuses every redirect, so the 3xx itself is the answer, its body included (Apple's reference for
/// this method: nil refuses "the redirect and return[s] the body of the redirect response"; it is
/// called for tasks in default and ephemeral sessions). The client reads a 3xx as a plain failure
/// (`refused`). No API route redirects; one put in front of a route later, such as a Cloudflare rule,
/// would otherwise be followed:
/// - perhaps without the token (CFNetwork drops `Authorization` on a redirect, WebKit bug 230935), and
///   the 401 at the other end would end the session;
/// - or with the token, to wherever the redirect pointed.
nonisolated final class RedirectRefusal: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
