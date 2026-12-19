import Foundation

/// A request that did not give the answer asked for. `kind` is what the app does about it, read from
/// the server's `{error, ...}` answer (`HttpError` in server/app-helpers.js and the error handler in
/// server/app.js); `message`
/// is what the person is shown.
public struct APIError: Error, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// `app_too_old`, on any status: the server refuses this version of the app. Show "Update the app".
        /// The minimum is nil if the answer did not say it.
        case appTooOld(minAppVersion: String?)
        /// 401 without `wrong_password`, `apple_failed` or `google_failed`: the session is over ("Please sign in."), or
        /// signing in failed ("Wrong name or password."). The client forgets a token the request carried,
        /// except at sign-in (`APIClient.signIn`), where the session held goes on.
        case notSignedIn
        /// 401 with `wrong_password`: a password asked for again (deleting the account, changing the
        /// email address) was wrong. The session goes on.
        case wrongPassword
        /// 401 with `apple_failed`: the server could not check a Sign in with Apple, at sign-in or at the
        /// one that confirms deleting the account. The session goes on; a new nonce is needed to try again.
        case appleFailed
        /// 401 with `google_failed`: the server could not check a Sign in with Google, at sign-in, at
        /// linking a Google account, or at the one that confirms deleting the account (#351). The session
        /// goes on; a new nonce is needed to try again.
        case googleFailed
        /// 403 with `needs_email`: the AI needs a confirmed email address or a linked Google account first.
        case needsEmail
        /// 409: a name or address taken, the consent's wording changed since it was shown, an admin
        /// that cannot be deleted.
        case conflict
        /// 413: the body, or the photo in it, is too large.
        case tooLarge
        /// 429: too many of something; `retryAfter` says how long to wait when the server knows.
        case tooMany
        /// 503: busy for a moment (`retryAfter` 5 while the password queue is full), or something the
        /// server depends on is not answering.
        case unavailable
        /// 507: the server's storage is full; reading, editing and deleting still work.
        case storageFull
        /// Any other status that is not a success: 400, a 403 without `needs_email`, 404, 422, 500, 502...
        case refused
        /// A success whose body is not the answer asked for.
        case unreadable
        /// No answer at all: no connection, or the request timed out.
        case noConnection
    }

    public let kind: Kind
    /// The answer's HTTP status; nil when there was no answer.
    public let status: Int?
    /// The server's `error`, or "Request failed (<status>)." when it sent none, as `api()` in
    /// public/app.js says.
    public let message: String
    /// Seconds to wait before trying again, from the answer's Retry-After, when it had one.
    public let retryAfter: Int?
    /// `label: true` (the barcode routes): the lookup failed, but photographing the label still works.
    public let label: Bool
    /// `store_barcode` on the 404 of GET /api/foods/barcode/:code: the barcode is a store's own number,
    /// "weighed" or "store", that no food database can be said to know (`storeMiss` in server/barcode-routes.js).
    public let storeBarcode: String?

    public init(kind: Kind, status: Int?, message: String, retryAfter: Int? = nil, label: Bool = false, storeBarcode: String? = nil) {
        self.kind = kind
        self.status = status
        self.message = message
        self.retryAfter = retryAfter
        self.label = label
        self.storeBarcode = storeBarcode
    }

    /// No answer: the words of `api()` in public/app.js when its fetch fails.
    public static let noConnection = APIError(kind: .noConnection, status: nil, message: "No connection to the server.")

    /// A success whose body could not be read as the answer asked for.
    public static func unreadable(status: Int) -> APIError {
        APIError(kind: .unreadable, status: status, message: "The server's answer could not be read.")
    }

    /// What an answer means: nil when it is the answer asked for, a success without `app_too_old`.
    /// `app_too_old` is looked for first, on any status: it is the one answer an app that has shipped
    /// must always understand. Then the status decides, as `api()` in public/app.js does, whatever the
    /// body is, so an answer that is not the server's JSON (a Cloudflare page) still has a kind.
    public static func from(status: Int, body: Data, retryAfter: String?) -> APIError? {
        let said = (try? JSONDecoder().decode(ErrorBody.self, from: body)) ?? ErrorBody()
        let kind: Kind
        if said.appTooOld {
            kind = .appTooOld(minAppVersion: said.minAppVersion)
        } else if (200..<300).contains(status) {
            return nil
        } else {
            switch status {
            case 401:
                kind = said.wrongPassword ? .wrongPassword : said.appleFailed ? .appleFailed : said.googleFailed ? .googleFailed : .notSignedIn
            case 403: kind = said.needsEmail ? .needsEmail : .refused
            case 409: kind = .conflict
            case 413: kind = .tooLarge
            case 429: kind = .tooMany
            case 503: kind = .unavailable
            case 507: kind = .storageFull
            default: kind = .refused
            }
        }
        // `data?.error || ...`: an empty message is no message.
        let message = said.error.flatMap { $0.isEmpty ? nil : $0 } ?? "Request failed (\(status))."
        return APIError(
            kind: kind, status: status, message: message, retryAfter: seconds(retryAfter), label: said.label,
            storeBarcode: said.storeBarcode
        )
    }

    /// What a screen shows when a request throws, as `run()` in public/app.js shows `err.message`:
    /// nothing for an answer thrown away (`StaleAnswer`, which the page does not show either) or for a
    /// request cancelled because its screen went away; an `APIError`'s message; and the description of
    /// anything else.
    public static func message(for error: any Error) -> String? {
        switch error {
        case is StaleAnswer, is CancellationError:
            return nil
        case let failure as APIError:
            return failure.message
        default:
            return error.localizedDescription
        }
    }

    /// Retry-After as whole seconds (RFC 9110 section 10.2.3, delay-seconds), the only form the server
    /// sends. Nil for the date form, and for anything else.
    static func seconds(_ header: String?) -> Int? {
        guard let header else { return nil }
        let text = header.trimmingCharacters(in: [" ", "\t"])
        guard !text.isEmpty, text.utf8.allSatisfy(JS.isDigit) else { return nil }
        return Int(text)
    }
}

/// The fields of the server's `{error, ...}` answer that decide what the app does. A field of another
/// type counts as absent, and a body that is not a JSON object has none of them.
private struct ErrorBody: Decodable {
    var error: String?
    var appTooOld = false
    var minAppVersion: String?
    var wrongPassword = false
    var appleFailed = false
    var googleFailed = false
    var needsEmail = false
    var label = false
    var storeBarcode: String?

    private enum CodingKeys: String, CodingKey {
        case error, label
        case storeBarcode = "store_barcode"
        case appTooOld = "app_too_old"
        case minAppVersion = "min_app_version"
        case wrongPassword = "wrong_password"
        case appleFailed = "apple_failed"
        case googleFailed = "google_failed"
        case needsEmail = "needs_email"
    }

    init() {}

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        error = try? c.decode(String.self, forKey: .error)
        appTooOld = (try? c.decode(Bool.self, forKey: .appTooOld)) == true
        minAppVersion = try? c.decode(String.self, forKey: .minAppVersion)
        wrongPassword = (try? c.decode(Bool.self, forKey: .wrongPassword)) == true
        appleFailed = (try? c.decode(Bool.self, forKey: .appleFailed)) == true
        googleFailed = (try? c.decode(Bool.self, forKey: .googleFailed)) == true
        needsEmail = (try? c.decode(Bool.self, forKey: .needsEmail)) == true
        label = (try? c.decode(Bool.self, forKey: .label)) == true
        storeBarcode = try? c.decode(String.self, forKey: .storeBarcode)
    }
}
