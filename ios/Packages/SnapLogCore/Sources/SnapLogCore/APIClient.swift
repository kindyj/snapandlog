import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The network call itself: URLSession's in the app (`URLSessionTransport`), a stand-in in the tests.
public protocol HTTPTransport: Sendable {
    /// Sends the request and gives back the answer, whatever its status. A redirect is not followed: the
    /// 3xx is the answer. Throws only when there is no answer: no connection or a timeout, or
    /// `CancellationError` when the task was cancelled.
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
    /// Sends the request and writes the answer's body, whatever its status, to a new file at `file`,
    /// holding no more of it in memory than a piece at a time. Redirects and errors are as for `send`; an
    /// error may also say that the file could not be written.
    func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse
}

extension HTTPTransport {
    /// For a stand-in whose tests download nothing.
    public func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse {
        throw URLError(.unsupportedURL)
    }
}

/// Where the session's token is kept between launches: the Keychain in the app (`KeychainTokenStore`).
public protocol TokenStore: Sendable {
    /// The token kept, or nil when there is none or it cannot be read.
    func load() -> String?
    /// Keeps `token`, or removes the one kept when it is nil.
    func save(_ token: String?) throws
    /// True when the token `load()` gives was kept from an earlier launch, as the Keychain's is; false
    /// for a store that starts afresh with each launch (a Debug build's `LaunchTokenStore`). True unless
    /// the store says otherwise.
    var outlivesTheLaunch: Bool { get }
}

extension TokenStore {
    public var outlivesTheLaunch: Bool { true }
}

/// What a request's answer means for the whole app, whichever screen sent it. The client awaits the
/// handler (`onEvent`) before it returns the answer or throws.
public enum APIEvent: Equatable, Sendable {
    /// The server refuses this version of the app (`app_too_old`): show "Update the app".
    case appTooOld(minAppVersion: String?)
    /// The session this app held is over: a 401 without `wrong_password`, `apple_failed` or `google_failed` to a request
    /// that carried the token still held. The token is already forgotten; forget the account's data and show sign-in.
    case sessionEnded
    /// A request that may have used one of the account's AI uses (`AIUse.mayUse`) was answered,
    /// whether it worked or was refused. Ask for /api/me again when the signed-in user's `ai` is not
    /// nil, as `api()` in public/app.js does (issue #65).
    case aiUseAnswered
}

/// The answer to a request sent for a session the client has let go of while the request was out:
/// signed out, ended by a 401, or replaced by another sign-in. It belongs to an account the app no
/// longer shows, so it is thrown away, as `StaleAnswer` in public/app.js is. A screen shows nothing for
/// it (`APIError.message(for:)` is nil).
public struct StaleAnswer: Error, Equatable, Sendable {
    public init() {}
}

/// The app's way to the server: it adds the app's version and the session's token to every request
/// (`APIRequest.urlRequest`), reads every answer by `APIError.from`, and keeps the token. Everything but
/// the network call is here, so it is tested on Linux; the app gives it URLSession and the Keychain
/// (`APIClient.live()` in ios/SnapAndLog/Networking).
public actor APIClient {
    public static let liveBaseURL = URL(string: "https://snapandlog.com")!

    public nonisolated let baseURL: URL
    /// What every request says in Snaplog-App-Version: the app's CFBundleShortVersionString.
    public nonisolated let appVersion: String
    private let transport: any HTTPTransport
    private let tokens: any TokenStore
    private var token: String?
    /// How many times the client has let go of a token it held, as `accountEpoch` in public/app.js
    /// counts the accounts the page forgot. An answer to a request sent with a token is kept only while
    /// this is what it was when the request went out.
    private var epoch = 0
    /// True while the token held is the one an earlier launch kept (`TokenStore.outlivesTheLaunch`):
    /// from the start until the client first lets go of a token.
    private var holdsEarlierLaunchToken: Bool
    private var eventHandler: (@Sendable (APIEvent) async -> Void)?

    /// Reads the token kept from an earlier launch, if any.
    public init(baseURL: URL = liveBaseURL, appVersion: String, transport: any HTTPTransport, tokens: any TokenStore) {
        self.baseURL = baseURL
        self.appVersion = appVersion
        self.transport = transport
        self.tokens = tokens
        let kept = tokens.load()
        self.token = kept
        holdsEarlierLaunchToken = kept != nil && tokens.outlivesTheLaunch
    }

    /// True while the client holds a token. The server may still have ended its session: the next
    /// request then finds out.
    public var isSignedIn: Bool { token != nil }

    public func onEvent(_ handler: @escaping @Sendable (APIEvent) async -> Void) {
        eventHandler = handler
    }

    /// Sends the request and decodes its answer. Throws `APIError`, `StaleAnswer`, or `CancellationError`.
    public func send<Answer: Decodable & Sendable>(_ request: APIRequest, as answer: Answer.Type) async throws -> Answer {
        let (data, status) = try await exchange(request)
        do {
            return try JSONDecoder().decode(Answer.self, from: data)
        } catch {
            throw APIError.unreadable(status: status)
        }
    }

    /// Sends the request and reads nothing of a success's body (`{ ok: true }`). Throws as `send(_:as:)`.
    public func send(_ request: APIRequest) async throws {
        _ = try await exchange(request)
    }

    /// Sends the request and gives back the body of a success as it came, for an answer that is not JSON:
    /// a meal's photo (`PhotoLoader`). A failure is read and thrown as `send(_:as:)` does.
    public func sendForBody(_ request: APIRequest) async throws -> Data {
        try await exchange(request).0
    }

    /// Sends the request and keeps the body of a success in a new file at `file`, for an answer too big to
    /// hold in memory: the downloads of Settings (`AccountDownload`). Gives back the name the server gives the
    /// file. A failure is read and thrown as `send(_:as:)` does, with a `DownloadFailure` when the phone
    /// could not write the file or the connection was lost part-way, and leaves nothing at `file`.
    ///
    /// Only an answer that names its file (`AccountDownload.fileName`) is one: a success without a name is
    /// something in between answering for the server, such as a Wi-Fi sign-in page.
    public func download(_ request: APIRequest, to file: URL) async throws -> String {
        var kept = false
        defer {
            if !kept { try? FileManager.default.removeItem(at: file) }
        }
        let sent = token
        let sentAt = epoch
        let response: HTTPURLResponse
        do {
            response = try await transport.download(request.urlRequest(baseURL: baseURL, appVersion: appVersion, token: sent), to: file)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as DownloadFailure {
            throw error
        } catch {
            throw APIError.noConnection
        }
        let name = AccountDownload.fileName(response)
        // A refusal is a line of JSON; a file is not read here at all.
        let body = name == nil ? Self.start(of: file) : Data()
        try await check(body, response, to: request, sent: sent, sentAt: sentAt)
        guard let name else { throw APIError.unreadable(status: response.statusCode) }
        kept = true
        return name
    }

    /// The first 64 KB of a file, more than any refusal of the server's.
    private static func start(of file: URL) -> Data {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return Data() }
        defer { try? handle.close() }
        return (try? handle.read(upToCount: 64 << 10)) ?? Data()
    }

    /// GET /api/config: what the sign-in screen needs.
    public func config() async throws -> Config {
        try await send(.get("/api/config"), as: Config.self)
    }

    /// GET /api/me: the signed-in person.
    public func me() async throws -> User {
        try await send(.get("/api/me"), as: UserAnswer.self).user
    }

    /// The check at launch: GET /api/me, and whether the token it signed in with is the one an earlier
    /// launch kept. When it is, the account is the one that launch showed, so what the app kept of it
    /// on the phone (the photos on disk) is this account's. Throws as `send(_:as:)`.
    public func checkSignIn() async throws -> (user: User, sameAsEarlierLaunch: Bool) {
        let user = try await me()
        // An answer to a token let go of meanwhile was thrown away (`StaleAnswer`), so the token held is
        // the one that was checked.
        return (user, holdsEarlierLaunchToken)
    }

    /// POST /api/login: signs in with a name and password, and keeps the session's token for every
    /// later request and the next launch. Throws as `send(_:as:)`, except `StaleAnswer`: a sign-in's
    /// answer is the account the person asked for, whatever was held when it went out.
    ///
    /// A 401 here means the name or password was wrong ("Wrong name or password."), never that the
    /// session held has ended: the server checks the password before it ends the session this request
    /// presented, so a wrong password leaves that session as it was.
    public func signIn(name: String, password: String) async throws -> User {
        try await startSession(.post("/api/login", json: SignInBody(name: name, password: password)))
    }

    /// POST /api/register (#31, A1): makes an account with a name and password and keeps its token, as
    /// `signIn` keeps one. Throws as `signIn`: 400 for a box not ticked, an address that is not one or a
    /// name that shows as blank, 403 for a wrong invite code, 409 for a name taken or a consent's wording
    /// changed, 429 when the day's sign-ups are full.
    public func signUp(_ body: PasswordSignUpBody) async throws -> PasswordSignedUp {
        let (data, status) = try await sessionAnswer(.post("/api/register", json: body))
        let answer = try keepSession(data, status: status)
        return PasswordSignedUp(user: answer.user, emailSent: answer.emailSent)
    }

    /// POST /api/apple/signin (issue #51): an Apple account an account here has is signed in, and its
    /// token kept, exactly as `signIn` keeps one; one nobody has gives the sign-up to finish
    /// (`signUpWithApple`), and keeps nothing. Throws as `signIn`. A 401 here is `appleFailed` (the token
    /// or the nonce was not taken), which ends nothing.
    public func signInWithApple(_ body: AppleSignInBody) async throws -> AppleSignInResult {
        let (data, status) = try await sessionAnswer(.post("/api/apple/signin", json: body))
        if let pending = try? JSONDecoder().decode(AppleSignUpPending.self, from: data) {
            return .needsSignUp(pending)
        }
        return .signedIn(try keepSession(data, status: status).user)
    }

    /// POST /api/apple/signup: makes the account for an Apple sign-in nobody had, and keeps its token,
    /// as `signIn` does. Throws as `signIn`: 400 for a box not ticked, 403 for a wrong invite code, 409
    /// for a name taken or a consent's wording changed, 410 when the sign-up ran out, 429 when the day's
    /// sign-ups are full.
    public func signUpWithApple(_ body: AppleSignUpBody) async throws -> User {
        try await startSession(.post("/api/apple/signup", json: body))
    }

    /// POST /api/google/signin (#351): a Google account an account here has is signed in, and its token
    /// kept, exactly as `signIn` keeps one; one nobody has gives the sign-up to finish
    /// (`signUpWithGoogle`), and keeps nothing. Throws as `signIn`. A 401 here is `googleFailed` (the ID
    /// token or the nonce was not taken), which ends nothing.
    public func signInWithGoogle(_ body: GoogleTokenBody) async throws -> GoogleSignInResult {
        let (data, status) = try await sessionAnswer(.post("/api/google/signin", json: body))
        if let pending = try? JSONDecoder().decode(GoogleSignUpPending.self, from: data) {
            return .needsSignUp(pending)
        }
        return .signedIn(try keepSession(data, status: status).user)
    }

    /// POST /api/google/signup: makes the account for a Google sign-in nobody had, and keeps its token,
    /// as `signIn` does. Throws as `signIn`: 400 for a box not ticked or a name that shows as blank, 403
    /// for a wrong invite code, 409 for a name taken or a consent's wording changed, 410 when the sign-up
    /// ran out, 429 when the day's sign-ups are full.
    public func signUpWithGoogle(_ body: GoogleSignUpBody) async throws -> User {
        try await startSession(.post("/api/google/signup", json: body))
    }

    /// Deletes the signed-in account with `request`: DELETE /api/me with the password, or POST
    /// /api/me/delete/apple or /api/me/delete/google with a fresh Apple or Google sign-in. Throws as
    /// `send(_:as:)`; a wrong password (`wrongPassword`) or an Apple or Google sign-in not taken
    /// (`appleFailed`, `googleFailed`) ends nothing.
    ///
    /// Once the server says it is done, the account and every session of it are gone there, so the
    /// client lets go of the token and the store forgets it, in the same turn of the actor as the answer
    /// is read, and tells the server nothing more: a logout would only be refused. A success that cannot be
    /// read is a deletion all the same, with nothing more to tell the person.
    @discardableResult
    public func deleteAccount(_ request: APIRequest) async throws -> AccountDeleted {
        let (data, _) = try await exchange(request)
        letGoOfToken()
        try? tokens.save(nil)
        return (try? JSONDecoder().decode(AccountDeleted.self, from: data)) ?? AccountDeleted(appleByHand: false)
    }

    /// Ends every session of the account, this one too: POST /api/logout/all (`SignOutEverywhere`).
    /// Throws as `send(_:as:)`, and a refusal or no answer ends nothing here: the other sessions may not
    /// have ended either, so the phone stays signed in, as the website does.
    ///
    /// Once the server says they are ended, the client lets go of the token and the store forgets it, in
    /// the same turn of the actor as the answer is read, and tells the server nothing more, as after a
    /// deletion: a logout would only be refused.
    public func signOutEverywhere() async throws {
        _ = try await exchange(.post("/api/logout/all"))
        letGoOfToken()
        try? tokens.save(nil)
    }

    /// Signs this phone out: forgets the token at once, so an answer still out for the session is thrown
    /// away and the next request carries no token. Then it tells the server (POST /api/logout with the
    /// token it forgot), so the session ends there too, without waiting for the answer: whatever the
    /// server says, or if it says nothing, this phone is signed out. A session the server never heard
    /// about ends by itself after its 30 days, and its token is no longer on the phone.
    ///
    /// The task it gives back ends when the server has answered or the request has failed; only a test
    /// needs it.
    @discardableResult
    public func signOut() -> Task<Void, Never> {
        let held = token
        letGoOfToken()
        // The app's store (`SignOutKeepingStore`) keeps the sign-out even if the Keychain cannot remove
        // the token: the next launch reads none, whether or not the logout below reaches the server.
        try? tokens.save(nil)
        guard let held else { return Task {} }
        let request = APIRequest.post("/api/logout").urlRequest(baseURL: baseURL, appVersion: appVersion, token: held)
        let transport = self.transport
        return Task { _ = try? await transport.send(request) }
    }

    /// A Debug build's base URL from the launch environment (`SNAPLOG_BASE_URL`), for the UI tests'
    /// stand-in server: an http or https address with a host and nothing after it but a "/". Nil for
    /// anything else.
    public static func debugBaseURL(_ text: String) -> URL? {
        guard let parts = URLComponents(string: text),
              parts.scheme == "http" || parts.scheme == "https",
              let host = parts.host, !host.isEmpty,
              parts.path.isEmpty || parts.path == "/",
              parts.query == nil, parts.fragment == nil, parts.user == nil, parts.password == nil
        else { return nil }
        return parts.url
    }

    /// The body and status of a success. Every answer is read the same way, whichever route sent it.
    private func exchange(_ request: APIRequest) async throws -> (Data, Int) {
        let sent = token
        let sentAt = epoch
        let (data, response) = try await transfer(request, token: sent)
        try await check(data, response, to: request, sent: sent, sentAt: sentAt)
        return (data, response.statusCode)
    }

    /// Reads the answer to a request sent with the token `sent` when the epoch was `sentAt`: tells the app
    /// what it means for the whole app, and throws unless it is a success to keep.
    private func check(_ data: Data, _ response: HTTPURLResponse, to request: APIRequest, sent: String?, sentAt: Int) async throws {
        // Sent with a token the client has let go of since: not an answer for the session held now.
        // A request sent with no token holds nothing of an account, and is never thrown away.
        func forgotten() -> Bool { sent != nil && epoch != sentAt }

        let failure = APIError.from(
            status: response.statusCode, body: data, retryAfter: response.value(forHTTPHeaderField: "Retry-After")
        )
        // About this version of the app, not the account, so told whoever the request was for.
        if case .appTooOld(let minimum)? = failure?.kind {
            await eventHandler?(.appTooOld(minAppVersion: minimum))
        }
        // Thrown away before anything else is done with it, so a 401 to an old session cannot end the
        // one held now: a sign-in made while this request was out is not undone.
        if forgotten() { throw StaleAnswer() }
        if let failure, failure.kind == .notSignedIn, sent != nil {
            letGoOfToken()
            // The session is over on the server, so a token the store fails to remove is harmless: the
            // app's store reads none at the next launch (`SignOutKeepingStore`), and any other would send
            // it, get the same 401 and try again.
            try? tokens.save(nil)
            await eventHandler?(.sessionEnded)
            throw failure
        }
        if AIUse.mayUse(method: request.method, path: request.path) {
            await eventHandler?(.aiUseAnswered)
            // The /api/me asked for there may have found the session over.
            if forgotten() { throw StaleAnswer() }
        }
        if let failure { throw failure }
    }

    /// Signing in: sends the request with the token held, if any (the server ends that session when it
    /// starts the new one, `startSession` in server/auth.js, so a phone never holds two), and keeps the
    /// new token in the same turn of the actor as the answer is read: nothing is awaited in between, so
    /// no other answer is read before the client holds the new session.
    private func startSession(_ request: APIRequest) async throws -> User {
        let (data, status) = try await sessionAnswer(request)
        return try keepSession(data, status: status).user
    }

    /// The body and status of a sign-in's or sign-up's success, sent with the token held. A failure is
    /// thrown, and never ends the session held: at sign-in a 401 is about the name, the password or the
    /// Apple or Google sign-in, not about that session. Never `StaleAnswer`: it is the account the person asked for.
    private func sessionAnswer(_ request: APIRequest) async throws -> (Data, Int) {
        let (data, response) = try await transfer(request, token: token)
        if let failure = APIError.from(
            status: response.statusCode, body: data, retryAfter: response.value(forHTTPHeaderField: "Retry-After")
        ) {
            if case .appTooOld(let minimum) = failure.kind {
                await eventHandler?(.appTooOld(minAppVersion: minimum))
            }
            throw failure
        }
        return (data, response.statusCode)
    }

    /// Reads `{user, token}` and holds the new session from now on. Called with nothing awaited since the
    /// answer came (`startSession`, `signInWithApple`, `signInWithGoogle`, `signUp`).
    private func keepSession(_ data: Data, status: Int) throws -> SignedIn {
        guard let answer = try? JSONDecoder().decode(SignedIn.self, from: data) else {
            throw APIError.unreadable(status: status)
        }
        letGoOfToken()
        token = answer.token
        // A store that refuses the token still leaves this launch signed in; the next launch asks the
        // person to sign in again.
        try? tokens.save(answer.token)
        return answer
    }

    /// Forgets the token held. An answer still out for it is thrown away when it comes (`StaleAnswer`).
    private func letGoOfToken() {
        if token != nil { epoch += 1 }
        token = nil
        holdsEarlierLaunchToken = false
    }

    /// The network call, with what every request carries. No answer is `APIError.noConnection`.
    private func transfer(_ request: APIRequest, token: String?) async throws -> (Data, HTTPURLResponse) {
        do {
            return try await transport.send(request.urlRequest(baseURL: baseURL, appVersion: appVersion, token: token))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw APIError.noConnection
        }
    }
}

/// The body of POST /api/login.
private struct SignInBody: Encodable {
    let name: String
    let password: String

    enum CodingKeys: String, CodingKey {
        case name, password
    }
}
