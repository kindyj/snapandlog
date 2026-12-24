import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// The client (APIClient): the token it keeps and sends, how it reads each answer, the answers it throws
// away because they came for a session it has let go of (`accountEpoch` and `StaleAnswer` in
// public/app.js), signing in and out, and the events the whole app acts on: an app too old, a session
// over, and an AI use answered, after which the page asks for /api/me again (`api()` in public/app.js).
// The network is a stand-in, FakeServer; the answers are the server's own (ServerAnswers).

/// A stand-in for the server: answers each request with the next canned answer, and keeps each request.
private actor FakeServer: HTTPTransport {
    enum Answer {
        case status(Int, String, headers: [String: String] = [:])
        case fails(any Error)
    }

    private var answers: [Answer]
    private(set) var sent: [URLRequest] = []
    /// Runs once, while the next request is out, before it is answered. A request it sends is answered
    /// first, from the front of the list.
    private var whileOut: (@Sendable () async -> Void)?

    init(_ answers: [Answer]) {
        self.answers = answers
    }

    func whileNextIsOut(_ run: @escaping @Sendable () async -> Void) {
        whileOut = run
    }

    var paths: [String] { sent.map { $0.url?.path ?? "" } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        sent.append(request)
        if let run = whileOut {
            whileOut = nil
            await run()
        }
        guard !answers.isEmpty else { throw Unexpected() }
        switch answers.removeFirst() {
        case .fails(let error):
            throw error
        case .status(let status, let body, let headers):
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
            return (Data(body.utf8), response)
        }
    }
}

private struct Unexpected: Error {}
private struct Refused: Error {}
private struct Offline: Error {}

/// The Keychain's stand-in. It can refuse every save, as a locked Keychain would.
private final class MemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: String?
    private var saving = 0
    private var refusing: Bool
    let outlivesTheLaunch: Bool

    init(_ token: String? = nil, refuses: Bool = false, outlivesTheLaunch: Bool = true) {
        kept = token
        refusing = refuses
        self.outlivesTheLaunch = outlivesTheLaunch
    }

    var token: String? { lock.withLock { kept } }
    var saves: Int { lock.withLock { saving } }
    /// Whether every save is refused from now on.
    var refuses: Bool {
        get { lock.withLock { refusing } }
        set { lock.withLock { refusing = newValue } }
    }

    func load() -> String? { token }

    func save(_ token: String?) throws {
        try lock.withLock {
            saving += 1
            if refusing { throw Refused() }
            kept = token
        }
    }
}

/// The UserDefaults flag's stand-in (`DefaultsSignOutMark`).
private final class MemoryMark: SignOutMark, @unchecked Sendable {
    private let lock = NSLock()
    private var on = false
    func isSet() -> Bool { lock.withLock { on } }
    func set(_ value: Bool) { lock.withLock { on = value } }
}

/// The events the client sent, in order.
private actor Events {
    private(set) var seen: [APIEvent] = []
    func add(_ event: APIEvent) { seen.append(event) }
}

private let base = URL(string: "http://127.0.0.1:8080")!

private func client(_ server: FakeServer, _ store: MemoryTokenStore, events: Events? = nil) async -> APIClient {
    let client = APIClient(baseURL: base, appVersion: "1.0", transport: server, tokens: store)
    if let events {
        await client.onEvent { await events.add($0) }
    }
    return client
}

private func bearer(_ request: URLRequest) -> String? {
    request.value(forHTTPHeaderField: "Authorization")
}

private func signIn(_ api: APIClient) async throws -> User {
    try await api.signIn(name: "Sam", password: "longenough")
}

// ---- signing in

@Test func signingInKeepsTheTokenAndEveryLaterRequestCarriesIt() async throws {
    let server = FakeServer([.status(200, ServerAnswers.config), .status(200, ServerAnswers.login), .status(200, ServerAnswers.me)])
    let store = MemoryTokenStore()
    let api = await client(server, store)
    #expect(await !api.isSignedIn)

    let config = try await api.config()
    #expect(config.signup == .invite)
    let user = try await signIn(api)
    #expect(user.name == "Sam")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    let me = try await api.me()
    #expect(me.name == "Sam")

    let sent = await server.sent
    #expect(sent.map { $0.url?.absoluteString } == [
        "http://127.0.0.1:8080/api/config", "http://127.0.0.1:8080/api/login", "http://127.0.0.1:8080/api/me",
    ])
    #expect(sent.map(\.httpMethod) == ["GET", "POST", "GET"])
    #expect(sent.allSatisfy { $0.value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0" })
    #expect(sent.map(bearer) == [nil, nil, "Bearer \(ServerAnswers.token)"])
    #expect(sent[1].value(forHTTPHeaderField: "Content-Type") == "application/json")
    #expect(sent[1].httpBody.map { String(decoding: $0, as: UTF8.self) } == #"{"name":"Sam","password":"longenough"}"#)
}

@Test func aFailedSignInWhileSignedOutEndsNothing() async throws {
    let server = FakeServer([.status(401, ServerAnswers.wrongNameOrPassword)])
    let store = MemoryTokenStore()
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) { try await signIn(api) }
    #expect(error?.kind == .notSignedIn)
    #expect(error?.message == "Wrong name or password.")
    #expect(store.saves == 0)
    #expect(await events.seen.isEmpty)
}

// Review of #319, follow-up 3: a wrong password at sign-in, sent while a session is held, is answered
// 401 without `wrong_password`. The server checked the password before it would have ended that
// session, so it is still live (the review saw /api/me answer 200 afterwards), and the client keeps it.
@Test func aWrongSignInWhileSignedInKeepsTheSessionHeld() async throws {
    let server = FakeServer([.status(401, ServerAnswers.wrongNameOrPassword), .status(200, ServerAnswers.me)])
    let store = MemoryTokenStore("held")
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) { try await signIn(api) }
    #expect(error?.kind == .notSignedIn)
    #expect(error?.message == "Wrong name or password.")
    #expect(await api.isSignedIn)
    #expect(store.token == "held")
    #expect(store.saves == 0)
    #expect(await events.seen.isEmpty)
    _ = try await api.me()
    #expect(await server.sent.map(bearer) == ["Bearer held", "Bearer held"])
}

@Test func signingInWhileSignedInSendsTheTokenHeldAndReplacesIt() async throws {
    let server = FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.me)])
    let store = MemoryTokenStore("held")
    let api = await client(server, store)

    _ = try await signIn(api)
    #expect(store.token == ServerAnswers.token)
    _ = try await api.me()
    // The token held goes with the sign-in, so the server ends that session as it starts the new one.
    #expect(await server.sent.map(bearer) == ["Bearer held", "Bearer \(ServerAnswers.token)"])
}

@Test func aSignInsAnswerIsKeptEvenIfTheSessionHeldEndedWhileItWasOut() async throws {
    // The second answer is for the request sent while the sign-in was out.
    let server = FakeServer([.status(401, ServerAnswers.pleaseSignIn), .status(200, ServerAnswers.login)])
    let store = MemoryTokenStore("old")
    let events = Events()
    let api = await client(server, store, events: events)
    await server.whileNextIsOut { _ = try? await api.me() }

    let user = try await signIn(api)
    #expect(user.name == "Sam")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen == [.sessionEnded])
}

@Test func aStoreThatRefusesTheTokenStillLetsThisLaunchUseIt() async throws {
    let server = FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.me)])
    let store = MemoryTokenStore(refuses: true)
    let api = await client(server, store)
    _ = try await signIn(api)
    #expect(await api.isSignedIn)
    #expect(store.token == nil)
    _ = try await api.me()
    #expect(await server.sent.map(bearer) == [nil, "Bearer \(ServerAnswers.token)"])
}

@Test func theWaitTheServerAsksForIsPassedOn() async throws {
    let server = FakeServer([
        .status(429, ServerAnswers.nameWait, headers: ["Retry-After": "1"]),
        .status(503, #"{"error":"The server is busy. Try again in a few seconds."}"#, headers: ["retry-after": "5"]),
    ])
    let api = await client(server, MemoryTokenStore())
    let tooMany = await #expect(throws: APIError.self) { try await signIn(api) }
    #expect(tooMany?.kind == .tooMany)
    #expect(tooMany?.message == "Too many wrong tries for that name. Wait 1 second and try again.")
    #expect(tooMany?.retryAfter == 1)
    let busy = await #expect(throws: APIError.self) { try await signIn(api) }
    #expect(busy?.kind == .unavailable)
    #expect(busy?.retryAfter == 5)
}

@Test func aSignInAnswerWithNoTokenIsUnreadableAndKeepsNothing() async throws {
    let server = FakeServer([.status(200, ServerAnswers.me)])
    let store = MemoryTokenStore("held")
    let api = await client(server, store)
    await #expect(throws: APIError.unreadable(status: 200)) { try await signIn(api) }
    #expect(store.token == "held")
}

// ---- the session ending

@Test func aTokenKeptAtAnEarlierLaunchIsUsed() async throws {
    let server = FakeServer([.status(200, ServerAnswers.me)])
    let api = await client(server, MemoryTokenStore("kept-before"))
    #expect(await api.isSignedIn)
    _ = try await api.me()
    #expect(await server.sent.map(bearer) == ["Bearer kept-before"])
}

@Test func aFourOhOneToTheTokenHeldEndsTheSession() async throws {
    let server = FakeServer([.status(401, ServerAnswers.pleaseSignIn), .status(200, ServerAnswers.config)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) { try await api.me() }
    #expect(error?.kind == .notSignedIn)
    #expect(error?.message == "Please sign in.")
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen == [.sessionEnded])

    _ = try await api.config()
    #expect(await server.sent.map(bearer) == ["Bearer \(ServerAnswers.token)", nil])
}

@Test func aWrongPasswordDoesNotEndTheSession() async throws {
    let server = FakeServer([.status(401, ServerAnswers.wrongPassword)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) {
        try await api.send(.delete("/api/me", json: ["password": "wrongwrong"]))
    }
    #expect(error?.kind == .wrongPassword)
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen.isEmpty)
}

@Test func twoFourOhOnesToOneTokenEndTheSessionOnce() async throws {
    let server = FakeServer([.status(401, ServerAnswers.pleaseSignIn), .status(401, ServerAnswers.pleaseSignIn)])
    let events = Events()
    let api = await client(server, MemoryTokenStore(ServerAnswers.token), events: events)
    await server.whileNextIsOut { _ = try? await api.me() }

    await #expect(throws: StaleAnswer.self) { try await api.me() }
    #expect(await events.seen == [.sessionEnded])
}

// ---- late answers (review of #319, follow-up 1)

@Test func anOldSessionsFourOhOneDoesNotUndoASignInMadeWhileItWasOut() async throws {
    // The first answer is for the sign-in sent while the request was out.
    let server = FakeServer([.status(200, ServerAnswers.login), .status(401, ServerAnswers.pleaseSignIn)])
    let store = MemoryTokenStore("old")
    let events = Events()
    let api = await client(server, store, events: events)
    await server.whileNextIsOut { _ = try? await signIn(api) }

    await #expect(throws: StaleAnswer.self) { try await api.me() }
    #expect(await server.sent.map(bearer) == ["Bearer old", "Bearer old"])
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen.isEmpty)
}

@Test func anAnswerForASessionReplacedWhileItWasOutIsThrownAway() async throws {
    let server = FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.meEveryFieldWithASeat)])
    let api = await client(server, MemoryTokenStore("old"))
    await server.whileNextIsOut { _ = try? await signIn(api) }

    await #expect(throws: StaleAnswer.self) { try await api.me() }
    #expect(await api.isSignedIn)
}

@Test func anAnswerForASessionSignedOutWhileItWasOutIsThrownAway() async throws {
    let server = FakeServer([.status(200, #"{"ok":true}"#), .status(200, ServerAnswers.me)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)
    await server.whileNextIsOut { await api.signOut().value }

    await #expect(throws: StaleAnswer.self) { try await api.me() }
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen.isEmpty)
}

@Test func anAnswerToARequestSentSignedOutIsKeptWhenASignInComesMeanwhile() async throws {
    let server = FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.config)])
    let api = await client(server, MemoryTokenStore())
    await server.whileNextIsOut { _ = try? await signIn(api) }

    let config = try await api.config()
    #expect(config.signup == .invite)
    #expect(await api.isSignedIn)
}

@Test func anAIUseWhoseAskForTheAccountFindsTheSessionOverIsThrownAway() async throws {
    let server = FakeServer([.status(200, #"{"estimate":{"title":"Apple"}}"#), .status(401, ServerAnswers.pleaseSignIn)])
    let api = await client(server, MemoryTokenStore(ServerAnswers.token))
    let events = Events()
    await api.onEvent { event in
        await events.add(event)
        if event == .aiUseAnswered { _ = try? await api.me() }
    }

    await #expect(throws: StaleAnswer.self) { try await api.send(.post("/api/analyze", json: ["note": "an apple"])) }
    #expect(await events.seen == [.aiUseAnswered, .sessionEnded])
    #expect(await !api.isSignedIn)
}

// ---- signing out

@Test func signingOutForgetsTheTokenAtOnceAndTellsTheServer() async throws {
    let server = FakeServer([.status(200, #"{"ok":true}"#), .status(200, ServerAnswers.config)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let api = await client(server, store)

    let told = await api.signOut()
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    await told.value
    _ = try await api.config()

    let sent = await server.sent
    #expect(sent.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } == ["POST /api/logout", "GET /api/config"])
    #expect(sent.map(bearer) == ["Bearer \(ServerAnswers.token)", nil])
    #expect(sent.allSatisfy { $0.value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0" })
}

@Test func signingOutWithNoAnswerFromTheServerStillSignsOut() async throws {
    let server = FakeServer([.fails(Offline())])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)
    await api.signOut().value
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen.isEmpty)
}

// Without the mark, a token the Keychain refused to remove at sign-out was read back at the next launch,
// which was signed in again when the logout had not reached the server either.
@Test func aSignOutTheStoreCannotKeepIsKeptByTheMarkAtTheNextLaunch() async throws {
    let keychain = MemoryTokenStore(ServerAnswers.token, refuses: true)
    let mark = MemoryMark()
    let store = SignOutKeepingStore(tokens: keychain, mark: mark)
    let api = APIClient(baseURL: base, appVersion: "1.0", transport: FakeServer([.fails(Offline())]), tokens: store)
    #expect(await api.isSignedIn)
    await api.signOut().value
    #expect(keychain.token == ServerAnswers.token, "the store kept it, and the server never heard")
    #expect(mark.isSet())

    let nextLaunch = APIClient(baseURL: base, appVersion: "1.0", transport: FakeServer([]), tokens: store)
    #expect(await !nextLaunch.isSignedIn)
    #expect(keychain.token == ServerAnswers.token, "still refused, so still there, and still not read")
    #expect(mark.isSet())

    keychain.refuses = false
    let later = APIClient(baseURL: base, appVersion: "1.0", transport: FakeServer([]), tokens: store)
    #expect(await !later.isSignedIn)
    #expect(keychain.token == nil, "removed once the store takes it")
    #expect(!mark.isSet())
}

@Test func theMarkIsClearedBySigningInAndSetByATokenTheStoreRefuses() async throws {
    let keychain = MemoryTokenStore()
    let mark = MemoryMark()
    mark.set(true)
    let store = SignOutKeepingStore(tokens: keychain, mark: mark)
    let api = APIClient(baseURL: base, appVersion: "1.0", transport: FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.login)]), tokens: store)
    _ = try await signIn(api)
    #expect(keychain.token == ServerAnswers.token)
    #expect(!mark.isSet())
    #expect(store.load() == ServerAnswers.token)

    // A new token the store will not take: this launch uses it, and the next starts signed out rather
    // than with the token the store still holds.
    keychain.refuses = true
    _ = try await signIn(api)
    #expect(await api.isSignedIn)
    #expect(mark.isSet())
    #expect(store.load() == nil)
}

@Test func signingOutWhileSignedOutSendsNothing() async throws {
    let server = FakeServer([])
    let api = await client(server, MemoryTokenStore())
    await api.signOut().value
    #expect(await server.sent.isEmpty)
}

// ---- reading answers

@Test func anAppTooOldIsToldOnAnyStatusAndKeepsItsToken() async throws {
    let server = FakeServer([.status(403, ServerAnswers.appTooOld), .status(200, ServerAnswers.appTooOld), .status(403, ServerAnswers.appTooOld)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    let first = await #expect(throws: APIError.self) { try await api.me() }
    #expect(first?.kind == .appTooOld(minAppVersion: "2.1"))
    let second = await #expect(throws: APIError.self) { try await api.config() }
    #expect(second?.kind == .appTooOld(minAppVersion: "2.1"))
    let atSignIn = await #expect(throws: APIError.self) { try await signIn(api) }
    #expect(atSignIn?.kind == .appTooOld(minAppVersion: "2.1"))
    #expect(await events.seen == [.appTooOld(minAppVersion: "2.1"), .appTooOld(minAppVersion: "2.1"), .appTooOld(minAppVersion: "2.1")])
    #expect(store.token == ServerAnswers.token)
}

@Test func afterAnAIUseTheAccountIsAskedForBeforeTheAnswerIsGiven() async throws {
    let server = FakeServer([
        .status(200, #"{"estimate":{"title":"Apple"}}"#), .status(200, ServerAnswers.me),
        .status(429, #"{"error":"You have used all 20 AI estimates for today. Enter the meal by hand."}"#), .status(200, ServerAnswers.me),
        .status(200, ServerAnswers.me),
    ])
    let api = await client(server, MemoryTokenStore(ServerAnswers.token))
    let events = Events()
    // What the app's handler does (issue #65): ask for /api/me again, here every time.
    await api.onEvent { event in
        await events.add(event)
        if event == .aiUseAnswered { _ = try? await api.me() }
    }

    try await api.send(.post("/api/analyze", json: ["note": "an apple"]))
    #expect(await server.paths == ["/api/analyze", "/api/me"], "the account was asked for before the answer came back")

    let refused = await #expect(throws: APIError.self) { try await api.send(.post("/api/analyze", json: ["note": "an apple"])) }
    #expect(refused?.kind == .tooMany)
    #expect(await server.paths == ["/api/analyze", "/api/me", "/api/analyze", "/api/me"], "a refused use asks too")

    _ = try await api.me()
    #expect(await events.seen == [.aiUseAnswered, .aiUseAnswered], "a request that uses no AI asks nothing")
}

@Test func noAnswerIsNoConnectionAndAsksNothing() async throws {
    let server = FakeServer([.fails(Offline())])
    let events = Events()
    let api = await client(server, MemoryTokenStore(ServerAnswers.token), events: events)
    await #expect(throws: APIError.noConnection) { try await api.send(.post("/api/analyze", json: ["note": "an apple"])) }
    #expect(await events.seen.isEmpty)
    #expect(await api.isSignedIn)
}

@Test func aCancelledRequestIsCancelledNotNoConnection() async throws {
    let server = FakeServer([.fails(CancellationError())])
    let api = await client(server, MemoryTokenStore())
    await #expect(throws: CancellationError.self) { try await api.config() }
}

@Test func aSuccessThatIsNotTheAnswerAskedForIsUnreadable() async throws {
    let server = FakeServer([.status(200, "<html>Just a moment...</html>"), .status(200, ServerAnswers.config)])
    let api = await client(server, MemoryTokenStore())
    await #expect(throws: APIError.unreadable(status: 200)) { try await api.config() }
    await #expect(throws: APIError.unreadable(status: 200)) { try await api.me() } // a config is not a user
}

// Review of #319, follow-up 2: the app's transport does not follow a redirect, so the 3xx itself comes
// back. It is a plain failure, and ends no session, whatever the redirect pointed at.
@Test func aRedirectIsAPlainFailureThatEndsNothing() async throws {
    let server = FakeServer([.status(307, "<html>Moved</html>", headers: ["Location": "https://elsewhere.example/api/me"])])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) { try await api.me() }
    #expect(error?.kind == .refused)
    #expect(error?.message == "Request failed (307).")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen.isEmpty)
}

@Test func whatAScreenShowsForEachError() {
    #expect(APIError.message(for: StaleAnswer()) == nil)
    #expect(APIError.message(for: CancellationError()) == nil)
    #expect(APIError.message(for: APIError.noConnection) == "No connection to the server.")
    #expect(APIError.message(for: APIError(kind: .notSignedIn, status: 401, message: "Wrong name or password.")) == "Wrong name or password.")
    // Anything else says what it is; its words are Foundation's, which differ between Linux and iOS.
    #expect(APIError.message(for: Unexpected()) != nil)
}

@Test func aDebugBuildMayPointAtAnotherServer() {
    let good = ["http://127.0.0.1:8080", "http://localhost:51234/", "https://snapandlog.com"]
    for text in good {
        #expect(APIClient.debugBaseURL(text)?.absoluteString == text, "\(text)")
    }
    let bad = ["", "127.0.0.1:8080", "ftp://127.0.0.1", "http://", "http://127.0.0.1:8080/api", "http://127.0.0.1:8080?x=1",
               "http://127.0.0.1:8080/#x", "http://user:pw@127.0.0.1", "not a url"]
    for text in bad {
        #expect(APIClient.debugBaseURL(text) == nil, "\(String(reflecting: text))")
    }
    #expect(APIClient.liveBaseURL.absoluteString == "https://snapandlog.com")
}

// ---- the check at launch (#31, A5): whose photos are on disk

@Test func theCheckAtLaunchSaysWhenItsTokenIsTheOneAnEarlierLaunchKept() async throws {
    let server = FakeServer([.status(200, ServerAnswers.me)])
    let api = await client(server, MemoryTokenStore("held"))

    let checked = try await api.checkSignIn()
    #expect(checked.user.name == "Sam")
    #expect(checked.sameAsEarlierLaunch)
    #expect(await server.sent.map(bearer) == ["Bearer held"])
}

@Test func aTokenThatStartedWithThisLaunchIsNotOneAnEarlierLaunchKept() async throws {
    // A Debug build's launch token (LaunchTokenStore) is given afresh to each launch.
    let server = FakeServer([.status(200, ServerAnswers.me)])
    let api = await client(server, MemoryTokenStore("held", outlivesTheLaunch: false))

    let checked = try await api.checkSignIn()
    #expect(!checked.sameAsEarlierLaunch)
}

@Test func afterAnySignInTheTokenIsNoLongerTheEarlierLaunchs() async throws {
    let server = FakeServer([.status(200, ServerAnswers.login), .status(200, ServerAnswers.me)])
    let api = await client(server, MemoryTokenStore("held"))

    _ = try await signIn(api)
    let checked = try await api.checkSignIn()
    #expect(!checked.sameAsEarlierLaunch)
}

@Test func afterTheSessionEndsTheTokenIsNoLongerTheEarlierLaunchs() async throws {
    let server = FakeServer([.status(401, ServerAnswers.pleaseSignIn), .status(200, ServerAnswers.login), .status(200, ServerAnswers.me)])
    let api = await client(server, MemoryTokenStore("held"))

    await #expect(throws: APIError.self) { try await api.checkSignIn() }
    _ = try await signIn(api)
    let checked = try await api.checkSignIn()
    #expect(!checked.sameAsEarlierLaunch)
}

// ---- Sign in with Apple and deleting the account (issue #51)

private func sentBody(_ request: URLRequest) -> String? {
    request.httpBody.map { String(decoding: $0, as: UTF8.self) }
}

@Test func aKnownAppleAccountSignsInAndItsTokenIsKeptAsAPasswordSignInsIs() async throws {
    let server = FakeServer([.status(200, ServerAnswers.appleSignedIn), .status(200, ServerAnswers.meAppleOnly)])
    let store = MemoryTokenStore()
    let api = await client(server, store)

    let result = try await api.signInWithApple(AppleSignInBody(identityToken: "fake:pat:\(ServerAnswers.appleNonceClaim)", nonce: "n.1", name: nil, authorizationCode: nil))
    guard case .signedIn(let user) = result else {
        Issue.record("not signed in: \(result)")
        return
    }
    #expect(user.name == "Pat Apple")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    _ = try await api.me()

    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/apple/signin", "/api/me"])
    #expect(sent[0].httpMethod == "POST")
    #expect(sentBody(sent[0]) == #"{"identity_token":"fake:pat:\#(ServerAnswers.appleNonceClaim)","nonce":"n.1"}"#)
    #expect(sent.map(bearer) == [nil, "Bearer \(ServerAnswers.token)"])
}

@Test func anAppleAccountNobodyHasGivesTheSignUpAndKeepsNothing() async throws {
    let server = FakeServer([.status(200, ServerAnswers.appleNeedsSignUp)])
    let store = MemoryTokenStore()
    let api = await client(server, store)

    let result = try await api.signInWithApple(AppleSignInBody(identityToken: "t", nonce: "n", name: "Pat", authorizationCode: nil))
    #expect(result == .needsSignUp(AppleSignUpPending(
        signupToken: "AvClkjiyuJj19i1BPuqD371Tw65oGB22eaWLvYLjb-o", email: "pat@privaterelay.example", name: "Pat", expiresIn: 900
    )))
    #expect(await !api.isSignedIn)
    #expect(store.saves == 0)
    let sent = await server.sent
    #expect(sent.map(sentBody) == [#"{"identity_token":"t","name":"Pat","nonce":"n"}"#])
}

@Test func anAppleSignInTheServerCouldNotCheckKeepsNothing() async throws {
    let server = FakeServer([.status(401, ServerAnswers.appleFailed)])
    let store = MemoryTokenStore()
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) {
        try await api.signInWithApple(AppleSignInBody(identityToken: "t", nonce: "n", name: nil, authorizationCode: nil))
    }
    #expect(error?.kind == .appleFailed)
    #expect(store.saves == 0)
    #expect(await events.seen.isEmpty)
}

@Test func anAppleSignUpKeepsItsTokenAndARefusalKeepsNothing() async throws {
    let server = FakeServer([.status(409, ServerAnswers.signUpNameTaken), .status(201, ServerAnswers.appleSignUpMade)])
    let store = MemoryTokenStore()
    let api = await client(server, store)
    let form = AppleSignUpBody(signupToken: "tok", name: "Pat", adult: true, healthConsent: true, consentVersion: "2026-12-06", familyCode: "pancakes")

    let taken = await #expect(throws: APIError.self) { try await api.signUpWithApple(form) }
    #expect(taken?.kind == .conflict)
    #expect(store.saves == 0)
    let user = try await api.signUpWithApple(form)
    #expect(user.apple?.email == "pat@privaterelay.example")
    #expect(store.token == ServerAnswers.token)
    #expect(await server.sent.map { $0.url?.path } == ["/api/apple/signup", "/api/apple/signup"])
}

// ---- Sign in with Google in the app, linking and deleting with it (#351)

@Test func aKnownGoogleAccountSignsInAndItsTokenIsKeptAsAPasswordSignInsIs() async throws {
    let server = FakeServer([.status(200, ServerAnswers.googleSignedIn), .status(200, ServerAnswers.meGoogleOnly)])
    let store = MemoryTokenStore()
    let api = await client(server, store)

    let result = try await api.signInWithGoogle(GoogleTokenBody(idToken: "fake:pat:\(ServerAnswers.googleNonceClaim)", nonce: "n.1"))
    guard case .signedIn(let user) = result else {
        Issue.record("not signed in: \(result)")
        return
    }
    #expect(user.name == "Pat Google")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    _ = try await api.me()

    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/google/signin", "/api/me"])
    #expect(sent[0].httpMethod == "POST")
    #expect(sentBody(sent[0]) == #"{"id_token":"fake:pat:\#(ServerAnswers.googleNonceClaim)","nonce":"n.1"}"#)
    #expect(sent.map(bearer) == [nil, "Bearer \(ServerAnswers.token)"])
}

@Test func aGoogleAccountNobodyHasGivesTheSignUpAndKeepsNothing() async throws {
    let server = FakeServer([.status(200, ServerAnswers.googleNeedsSignUp)])
    let store = MemoryTokenStore()
    let api = await client(server, store)

    let result = try await api.signInWithGoogle(GoogleTokenBody(idToken: "t", nonce: "n"))
    #expect(result == .needsSignUp(GoogleSignUpPending(
        signupToken: "fWclnYnky4JGqH6jzIWGAddZmuOEAq6nzv7kBOOk0Ck", email: "pat@example.com", name: "Pat", expiresIn: 900
    )))
    #expect(await !api.isSignedIn)
    #expect(store.saves == 0)
}

@Test func aGoogleSignInTheServerCouldNotCheckKeepsNothingAndEndsNothing() async throws {
    let server = FakeServer([.status(401, ServerAnswers.googleFailed)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    let error = await #expect(throws: APIError.self) { try await api.signInWithGoogle(GoogleTokenBody(idToken: "t", nonce: "n")) }
    #expect(error?.kind == .googleFailed)
    // The session held before is still held.
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen.isEmpty)
}

@Test func aGoogleSignUpKeepsItsTokenAndARefusalKeepsNothing() async throws {
    let server = FakeServer([.status(410, ServerAnswers.googleSignUpExpired), .status(201, ServerAnswers.googleSignUpMade)])
    let store = MemoryTokenStore()
    let api = await client(server, store)
    let form = GoogleSignUpBody(signupToken: "tok", name: "Pat Google", adult: true, healthConsent: true, consentVersion: "2026-12-06", familyCode: "pancakes")

    let late = await #expect(throws: APIError.self) { try await api.signUpWithGoogle(form) }
    #expect(late?.status == 410)
    #expect(store.saves == 0)
    let user = try await api.signUpWithGoogle(form)
    #expect(user.google?.email == "pat@example.com")
    #expect(store.token == ServerAnswers.token)
    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/google/signup", "/api/google/signup"])
    #expect(sentBody(sent[1]) ==
        #"{"adult":true,"consent_version":"2026-12-06","familyCode":"pancakes","health_consent":true,"name":"Pat Google","signup_token":"tok"}"#)
}

/// Linking from Settings: a Google sign-in the server could not check is said, and the session goes on;
/// "Please sign in." still ends it, as for any request.
@Test func aRefusedLinkEndsNothingUnlessTheSessionIsOver() async throws {
    let server = FakeServer([
        .status(200, ServerAnswers.linkNonce),
        .status(401, ServerAnswers.googleFailed),
        .status(409, ServerAnswers.linkTaken),
        .status(200, ServerAnswers.linkedPassword),
        .status(200, ServerAnswers.unlinkedPassword),
        .status(401, ServerAnswers.pleaseSignIn),
    ])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)
    let link = try APIRequest.post("/api/me/google", json: GoogleTokenBody(idToken: "t", nonce: "n"))

    _ = try await api.send(.post("/api/me/google/nonce"), as: GoogleNonce.self)
    for kind in [APIError.Kind.googleFailed, .conflict] {
        let error = await #expect(throws: APIError.self) { try await api.send(link, as: UserAnswer.self) }
        #expect(error?.kind == kind)
        #expect(await api.isSignedIn)
    }
    #expect(try await api.send(link, as: UserAnswer.self).user.canUnlinkGoogle)
    #expect(try await api.send(.delete("/api/me/google"), as: UserAnswer.self).user.google == nil)
    #expect(await events.seen.isEmpty)

    let over = await #expect(throws: APIError.self) { try await api.send(link, as: UserAnswer.self) }
    #expect(over?.kind == .notSignedIn)
    #expect(await !api.isSignedIn)
    #expect(await events.seen == [.sessionEnded])
    #expect(await server.sent.map(bearer).allSatisfy { $0 == "Bearer \(ServerAnswers.token)" })
}

@Test func aRefusedGoogleDeletionEndsNothingAndADoneOneLetsGoOfTheToken() async throws {
    let server = FakeServer([
        .status(401, ServerAnswers.googleFailed),
        .status(403, ServerAnswers.googleDeleteWrongAccount),
        .status(200, ServerAnswers.deleted),
    ])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)
    let google = try APIRequest.post("/api/me/delete/google", json: GoogleTokenBody(idToken: "t", nonce: "n"))

    for kind in [APIError.Kind.googleFailed, .refused] {
        let error = await #expect(throws: APIError.self) { try await api.deleteAccount(google) }
        #expect(error?.kind == kind)
        #expect(await api.isSignedIn)
        #expect(store.token == ServerAnswers.token)
    }
    try await api.deleteAccount(google)
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen.isEmpty)
    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/me/delete/google", "/api/me/delete/google", "/api/me/delete/google"])
    #expect(sentBody(sent[2]) == #"{"id_token":"t","nonce":"n"}"#)
}

// ---- making an account with a password, and "Forgot password?" (#31, A1)

@Test func aPasswordSignUpKeepsItsTokenAsASignInDoesAndARefusalKeepsNothing() async throws {
    let server = FakeServer([
        .status(409, ServerAnswers.registerOldConsent), .status(201, ServerAnswers.registerMadeWithEmail), .status(200, ServerAnswers.me),
    ])
    let store = MemoryTokenStore()
    let events = Events()
    let api = await client(server, store, events: events)
    let body = PasswordSignUpBody(
        name: "Sam", password: "longenough", adult: true, healthConsent: true, consentVersion: "2026-12-06",
        familyCode: "pancakes", email: "sam@example.com"
    )

    let old = await #expect(throws: APIError.self) { try await api.signUp(body) }
    #expect(old?.kind == .conflict)
    #expect(await !api.isSignedIn)
    #expect(store.saves == 0)
    let made = try await api.signUp(body)
    #expect(made.user.name == "Sam")
    #expect(made.emailSent == true)
    #expect(await api.isSignedIn)
    // Kept in the store, so the next launch is still signed in.
    #expect(store.token == ServerAnswers.token)
    _ = try await api.me()
    #expect(await events.seen.isEmpty)

    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/register", "/api/register", "/api/me"])
    #expect(sent.map(\.httpMethod) == ["POST", "POST", "GET"])
    #expect(sent.map(bearer) == [nil, nil, "Bearer \(ServerAnswers.token)"])
    #expect(sent[1].value(forHTTPHeaderField: "Content-Type") == "application/json")
    #expect(sent[1].value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0")
    #expect(sentBody(sent[1]) ==
        #"{"adult":true,"consent_version":"2026-12-06","email":"sam@example.com","familyCode":"pancakes","health_consent":true,"name":"Sam","password":"longenough"}"#)
}

@Test func aPasswordSignUpWithNoAddressSaysNothingOfALink() async throws {
    let server = FakeServer([.status(201, ServerAnswers.registerMade), .status(201, ServerAnswers.registerMadeLinkNotSent)])
    let api = await client(server, MemoryTokenStore())
    let body = PasswordSignUpBody(
        name: "Pat", password: "longenough", adult: true, healthConsent: true, consentVersion: "2026-12-06", familyCode: nil, email: nil
    )
    #expect(try await api.signUp(body).emailSent == nil)
    #expect(try await api.signUp(body).emailSent == false)
}

@Test func forgotPasswordAsksSignedOutAndAnAnswerWithoutATokenKeepsNothing() async throws {
    let server = FakeServer([.status(429, ServerAnswers.forgotTooMany), .status(200, ServerAnswers.forgotTaken)])
    let store = MemoryTokenStore()
    let api = await client(server, store)
    let ask = try APIRequest.post("/api/password/forgot", json: ForgotPassword.body(" sam@example.com "))

    let tooMany = await #expect(throws: APIError.self) { try await api.send(ask) }
    #expect(tooMany?.kind == .tooMany)
    try await api.send(ask)
    #expect(await !api.isSignedIn)
    #expect(store.saves == 0)
    let sent = await server.sent
    #expect(sent.map { $0.url?.path } == ["/api/password/forgot", "/api/password/forgot"])
    #expect(sent.map(bearer) == [nil, nil])
    #expect(sent.map(sentBody) == [#"{"email":"sam@example.com"}"#, #"{"email":"sam@example.com"}"#])
}

@Test func deletingTheAccountLetsGoOfTheTokenAndTellsTheServerNothingMore() async throws {
    let server = FakeServer([.status(200, ServerAnswers.deleted), .status(200, ServerAnswers.configApple)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    try await api.deleteAccount(.post("/api/me/delete/apple", json: AppleDeleteBody(identityToken: "t", nonce: "n", authorizationCode: nil)))
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen.isEmpty)
    _ = try await api.config()

    let sent = await server.sent
    // No POST /api/logout: the session is gone with the account.
    #expect(sent.map { $0.url?.path } == ["/api/me/delete/apple", "/api/config"])
    #expect(sent.map(bearer) == ["Bearer \(ServerAnswers.token)", nil])
    #expect(sentBody(sent[0]) == #"{"identity_token":"t","nonce":"n"}"#)
}

@Test func aDeletionSaysWhetherThePersonMustTakeTheAppOffTheirAppleAccount() async throws {
    for (body, byHand) in [(ServerAnswers.deletedByHand, true), (ServerAnswers.deleted, false), ("not JSON", false)] {
        let store = MemoryTokenStore(ServerAnswers.token)
        let api = await client(FakeServer([.status(200, body)]), store, events: Events())
        let deleted = try await api.deleteAccount(.delete("/api/me", json: PasswordBody(password: "longenough")))
        #expect(deleted.appleByHand == byHand)
        #expect(store.token == nil)
    }
}

@Test func aRefusedDeletionEndsNothingUnlessTheSessionIsOver() async throws {
    let server = FakeServer([
        .status(401, ServerAnswers.appleFailed),
        .status(403, ServerAnswers.deleteWrongAccount),
        .status(401, ServerAnswers.wrongPassword),
        .status(409, ServerAnswers.deleteHasPassword),
        .status(401, ServerAnswers.pleaseSignIn),
    ])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)
    let apple = try APIRequest.post("/api/me/delete/apple", json: AppleDeleteBody(identityToken: "t", nonce: "n", authorizationCode: nil))

    for kind in [APIError.Kind.appleFailed, .refused, .wrongPassword, .conflict] {
        let error = await #expect(throws: APIError.self) { try await api.deleteAccount(apple) }
        #expect(error?.kind == kind)
        #expect(await api.isSignedIn)
        #expect(store.token == ServerAnswers.token)
    }
    #expect(await events.seen.isEmpty)

    // A 401 without `apple_failed` is a session that has ended, as for any request.
    let over = await #expect(throws: APIError.self) { try await api.deleteAccount(apple) }
    #expect(over?.kind == .notSignedIn)
    #expect(await !api.isSignedIn)
    #expect(await events.seen == [.sessionEnded])
}

// ---- signing out everywhere

@Test func signingOutEverywhereLetsGoOfTheTokenOnceTheServerSaysEverySessionEnded() async throws {
    let server = FakeServer([.status(200, ServerAnswers.loggedOutEverywhere), .status(200, ServerAnswers.config)])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    try await api.signOutEverywhere()
    #expect(await !api.isSignedIn)
    #expect(store.token == nil)
    #expect(await events.seen.isEmpty)
    _ = try await api.config()

    let sent = await server.sent
    // No POST /api/logout after it: this session ended with the others.
    #expect(sent.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" } == ["POST /api/logout/all", "GET /api/config"])
    #expect(sent.map(bearer) == ["Bearer \(ServerAnswers.token)", nil])
    #expect(sentBody(sent[0]) == nil, "a body was sent")
}

@Test func signingOutEverywhereWithNoAnswerOrARefusalStaysSignedIn() async throws {
    let server = FakeServer([
        .fails(Offline()),
        .status(500, #"{"error":"Something went wrong on the server."}"#),
        .status(401, ServerAnswers.pleaseSignIn),
    ])
    let store = MemoryTokenStore(ServerAnswers.token)
    let events = Events()
    let api = await client(server, store, events: events)

    // The other sessions may not have ended: this one stays, and the card says why.
    await #expect(throws: APIError.noConnection) { try await api.signOutEverywhere() }
    #expect(await api.isSignedIn)
    let refused = await #expect(throws: APIError.self) { try await api.signOutEverywhere() }
    #expect(refused?.message == "Something went wrong on the server.")
    #expect(await api.isSignedIn)
    #expect(store.token == ServerAnswers.token)
    #expect(await events.seen.isEmpty)

    // A session already over ends here as for any request.
    let over = await #expect(throws: APIError.self) { try await api.signOutEverywhere() }
    #expect(over?.kind == .notSignedIn)
    #expect(await !api.isSignedIn)
    #expect(await events.seen == [.sessionEnded])
}
