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

    /// A download task, which writes the body to a file of URLSession's as it comes; the file is then
    /// moved to `file`, on the same disk, so no second copy of it is ever made.
    func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse {
        let written: URL
        let response: URLResponse
        do {
            (written, response) = try await session.download(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        }
        do {
            guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            try FileManager.default.moveItem(at: written, to: file)
            return http
        } catch {
            try? FileManager.default.removeItem(at: written)
            throw error
        }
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
