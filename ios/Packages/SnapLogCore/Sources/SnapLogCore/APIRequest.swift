import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One request to the server's API, before `APIClient` adds what every request carries.
public struct APIRequest: Equatable, Sendable {
    public var method: String
    /// What follows the site's address, such as "/api/me": ASCII, any query already percent-encoded.
    public var path: String
    /// A JSON body, or nil.
    public var body: Data?

    public init(method: String, path: String, body: Data? = nil) {
        self.method = method
        self.path = path
        self.body = body
    }

    public static func get(_ path: String) -> APIRequest { APIRequest(method: "GET", path: path) }
    public static func post(_ path: String) -> APIRequest { APIRequest(method: "POST", path: path) }
    public static func delete(_ path: String) -> APIRequest { APIRequest(method: "DELETE", path: path) }

    public static func post(_ path: String, json: some Encodable) throws -> APIRequest {
        APIRequest(method: "POST", path: path, body: try encode(json))
    }

    public static func put(_ path: String, json: some Encodable) throws -> APIRequest {
        APIRequest(method: "PUT", path: path, body: try encode(json))
    }

    public static func delete(_ path: String, json: some Encodable) throws -> APIRequest {
        APIRequest(method: "DELETE", path: path, body: try encode(json))
    }

    /// How long this request waits for the server's next bytes, in seconds: `aiTimeout` for a request
    /// that may use one of the account's AI uses (`AIUse.mayUse`), `defaultTimeout` for every other.
    public var timeout: TimeInterval {
        AIUse.mayUse(method: method, path: path) ? Self.aiTimeout : Self.defaultTimeout
    }

    /// The wait of an AI call. Longer than Cloudflare waits for the server (its Proxy Read Timeout,
    /// 125 s), so that a slow AI call ends in the server's answer or Cloudflare's 524, and never in the
    /// app giving up while the server goes on and counts the use.
    public static let aiTimeout: TimeInterval = 130

    /// The wait of every other request: URLSession's own default (`timeoutIntervalForRequest`, 60 s).
    /// Twice the longest the server is silent on any route that is not an AI call: a meal saved with a
    /// photo signs in to Blob Storage for up to 10 s and uploads for up to 20 (`PHOTO_TIMEOUTS` in
    /// server/photos.js) before it answers. So sign-in and the check at launch give up on a stalled
    /// connection after a minute, not after the AI call's two.
    public static let defaultTimeout: TimeInterval = 60

    /// The request as it is sent. Every one says the app's version in `Snaplog-App-Version`, which is
    /// what makes it the app's to the server (`fromApp` in server/auth.js); a signed-in one carries
    /// `Authorization: Bearer <token>`. A body is JSON, as `jsonOnly` in server/app.js requires.
    /// Cookies are neither sent nor kept: the server reads none from the app and sets none for it.
    public func urlRequest(baseURL: URL, appVersion: String, token: String?) -> URLRequest {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        guard path.hasPrefix("/"), let url = URL(string: base + path) else {
            preconditionFailure("Not a path on the server: \(path)")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue(appVersion, forHTTPHeaderField: "Snaplog-App-Version")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token, !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    /// Each key is named by the body's own CodingKeys, as the server spells it (most are snake_case, but
    /// sign-up's invite code is `familyCode`); the encoder has no key strategy.
    private static func encode(_ value: some Encodable) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }
}
