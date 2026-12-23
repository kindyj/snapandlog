import Foundation
import Observation
import SnapLogCore
import XCTest

/// AppModel and the photos on disk (#31, A5): a launch whose check signs in with the token an earlier
/// launch kept keeps them, since they are that account's; every other way an account begins empties
/// them. This target compiles AppModel.swift and PhotoLoader.swift itself (ios/project.yml).
final class AppModelTests: XCTestCase {
    private let path = "/api/meals/2/thumb?v=qdrMrs1o5EbXYHDM"

    @MainActor
    func testALaunchWithTheTokenAnEarlierLaunchKeptKeepsThePhotosOnDisk() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        XCTAssertEqual(model.phase, .signedIn)
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 1, "the photo came from disk")
    }

    @MainActor
    func testALaunchWhoseTokenIsNewToItEmptiesThem() async throws {
        // A Debug build's SNAPLOG_TOKEN (LaunchTokenStore), as each UI test launches with.
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: false)), photoFolder: place)
        await model.start()
        XCTAssertEqual(model.phase, .signedIn)
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "the photo was fetched again")
    }

    @MainActor
    func testSigningInEmptiesThemAfterALaunchThatKeptThem() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        try await model.signIn(name: "Sam", password: "longenough")
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "a sign-in is an account beginning: the photo was fetched again")
    }

    @MainActor
    func testSigningOutEmptiesThem() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        await model.signOut()
        XCTAssertEqual(model.phase, .signedOut)
        // Signed out, so the photo is asked for with no token; the stand-in answers it all the same.
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "the photo was not kept on disk")
    }

    /// Signing out everywhere, once the server says every session ended (#31, A10): this phone is signed
    /// out as by Sign out, the token let go of and the photos on disk emptied.
    @MainActor
    func testSigningOutEverywhereEmptiesThemAndLetsGoOfTheToken() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        try await model.signOutEverywhere()
        XCTAssertEqual(model.phase, .signedOut)
        XCTAssertNil(model.user)
        XCTAssertNil(model.signInNote)
        XCTAssertNil(model.goodbye)
        let signedIn = await model.api.isSignedIn
        XCTAssertFalse(signedIn, "the token was kept")
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "the photo was not kept on disk")
    }

    @MainActor
    func testDeletingTheAccountEmptiesThemAndSignInSaysItWasDeleted() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        try await model.deleteAccount(.post("/api/me/delete/apple", json: AppleDeleteBody(identityToken: "fake:pat:x", nonce: "n", authorizationCode: nil)))
        XCTAssertEqual(model.phase, .signedOut)
        XCTAssertNil(model.user)
        XCTAssertEqual(model.goodbye, "Your account was deleted, with everything in it.")
        let signedIn = await model.api.isSignedIn
        XCTAssertFalse(signedIn, "the token was kept")
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "the photo was not kept on disk")

        // The next account to begin hears nothing of it.
        try await model.signIn(name: "Sam", password: "longenough")
        XCTAssertNil(model.goodbye)
    }

    /// A sign-up is an account beginning: the photos on disk go, as at a sign-in. With an address given,
    /// Today is told once where its link went; an account that ends first takes the words with it.
    @MainActor
    func testSigningUpEmptiesThemAndTodayIsToldOnceWhereTheLinkWent() async throws {
        let server = AccountStandIn()
        let place = newFolder()
        try await anEarlierLaunchFetchedThePhoto(server, place)

        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: place)
        await model.start()
        let body = PasswordSignUpBody(
            name: "Sam", password: "longenough", adult: true, healthConsent: true, consentVersion: "2026-12-06",
            familyCode: "pancakes", email: "sam@example.com"
        )
        try await model.signUp(body)
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.user?.email?.address, "sam@example.com")
        _ = try await model.photos.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "a sign-up is an account beginning: the photo was fetched again")

        let link = "A link is on its way to sam@example.com; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder."
        XCTAssertEqual(model.takeStartNotice(), link)
        XCTAssertNil(model.takeStartNotice(), "Today was told twice")

        // Signed out before Today took it: gone with the account.
        try await model.signUp(body)
        await model.signOut()
        XCTAssertNil(model.takeStartNotice(), "the next account would hear of the last one's link")

        // No address given: nothing to say.
        try await model.signUp(PasswordSignUpBody(
            name: "Sam", password: "longenough", adult: true, healthConsent: true, consentVersion: "2026-12-06",
            familyCode: "pancakes", email: nil
        ))
        XCTAssertNil(model.takeStartNotice())
    }

    // MARK: - The account asked for again (`refreshUser`)

    /// One request at a time; a call made while one is out has one more follow it, however many call,
    /// since the one out may be from before what they want to know of.
    @MainActor
    func testCallsWhileTheAccountIsAskedForAreAnsweredByOneMoreRequest() async throws {
        let server = ChangingAccount()
        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: newFolder())
        await model.start()
        XCTAssertEqual(model.user?.calorieGoal, 2000)

        await server.hold()
        let first = Task { await model.refreshUser() }
        try await server.waitForAsks(2)
        // Changed elsewhere after the request out was answered, then asked for twice more.
        await server.change(goal: 1800)
        let second = Task { await model.refreshUser() }
        let third = Task { await model.refreshUser() }
        try await Task.sleep(for: .milliseconds(200))
        var asks = await server.asks
        XCTAssertEqual(asks, 2, "a second request went out beside the first")
        await server.release()
        await first.value
        await second.value
        await third.value
        asks = await server.asks
        XCTAssertEqual(asks, 3)
        XCTAssertEqual(model.user?.calorieGoal, 1800)

        // Over: the next call asks again.
        await model.refreshUser()
        asks = await server.asks
        XCTAssertEqual(asks, 4)
    }

    /// An answer from before a save, coming after the save's own, does not put the old account back.
    @MainActor
    func testAnAnswerFromBeforeASaveIsDropped() async throws {
        let server = ChangingAccount()
        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: newFolder())
        await model.start()

        await server.hold()
        let asking = Task { await model.refreshUser() }
        try await server.waitForAsks(2)
        await server.change(goal: 1800)
        model.update(try JSONDecoder().decode(User.self, from: Data(ChangingAccount.account(goal: 1800).utf8)))
        let watch = AccountWatch(model)
        await server.release()
        await asking.value
        XCTAssertEqual(model.user?.calorieGoal, 1800)
        XCTAssertFalse(watch.changed, "the account from before the save was shown")
        let asks = await server.asks
        XCTAssertEqual(asks, 3, "the account was not asked for once more")
    }

    /// No answer leaves the account as it was; a session that ended signs out, as for any request; signed
    /// out, nothing is asked.
    @MainActor
    func testAFailureKeepsTheAccountAndAnEndedSessionSignsOut() async throws {
        let server = ChangingAccount()
        let model = AppModel(api: client(server, KeptToken(outlivesTheLaunch: true)), photoFolder: newFolder())
        await model.start()

        await server.fail(status: 503)
        await model.refreshUser()
        XCTAssertEqual(model.phase, .signedIn)
        XCTAssertEqual(model.user?.calorieGoal, 2000)

        await server.fail(status: 401)
        await model.refreshUser()
        XCTAssertEqual(model.phase, .signedOut)
        XCTAssertNil(model.user)
        XCTAssertEqual(model.signInNote, "Please sign in.")

        await model.refreshUser()
        let asks = await server.asks
        XCTAssertEqual(asks, 3, "the account was asked for with no one signed in")
    }

    // MARK: - Helpers

    /// On the main actor, as the tests are: a nonisolated async method would take the test case off it.
    @MainActor
    private func anEarlierLaunchFetchedThePhoto(_ server: AccountStandIn, _ place: URL) async throws {
        let earlier = PhotoLoader(client: client(server, KeptToken(outlivesTheLaunch: true)), folder: place)
        _ = try await earlier.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 1)
        XCTAssertEqual(((try? FileManager.default.contentsOfDirectory(atPath: place.path)) ?? []).count, 1, "kept on disk")
    }

    private func client(_ server: any HTTPTransport, _ tokens: KeptToken) -> APIClient {
        APIClient(baseURL: URL(string: "http://127.0.0.1:9")!, appVersion: "1.0", transport: server, tokens: tokens)
    }

    /// A folder no other test uses, in the simulator's temporary folder.
    private func newFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("AppModelTests-\(UUID().uuidString)", isDirectory: true)
    }
}

/// Answers /api/me and /api/login with the server's own answers (ServerAnswers.me and .login in the
/// package's tests), /api/register with the same account given an address, its link sent (as
/// ServerAnswers.registerMadeWithEmail), /api/logout and /api/me/delete/apple with `{ ok: true }`,
/// /api/logout/all with its own answer, and anything else with a photo, which it counts.
private actor AccountStandIn: HTTPTransport {
    private(set) var photos = 0
    private let user = #"{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":null,"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}"#

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        func answer(_ body: Data, type: String) -> (Data, HTTPURLResponse) {
            (body, HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!)
        }
        switch url.path {
        case "/api/me":
            return answer(Data(#"{"user":\#(user)}"#.utf8), type: "application/json")
        case "/api/login":
            return answer(Data(#"{"user":\#(user),"token":"a-made-up-token-for-the-swift-tests-0000000"}"#.utf8), type: "application/json")
        case "/api/register":
            let withEmail = user.replacingOccurrences(of: #""email":null"#, with: #""email":{"address":"sam@example.com","confirmed":false}"#)
            return answer(
                Data(#"{"user":\#(withEmail),"email_sent":true,"token":"a-made-up-token-for-the-swift-tests-0000000"}"#.utf8),
                type: "application/json"
            )
        case "/api/logout", "/api/me/delete/apple":
            return answer(Data(#"{"ok":true}"#.utf8), type: "application/json")
        case "/api/logout/all":
            // As ServerAnswers.loggedOutEverywhere.
            return answer(Data(#"{"ok":true,"ended":2}"#.utf8), type: "application/json")
        default:
            photos += 1
            return answer(Data([0xFF, 0xD8, 0xFF, 0xE0, 0x80, 0xFE, 0xFF, 0xD9]), type: "image/jpeg")
        }
    }
}

/// Answers GET /api/me with an account whose goal the test changes, or a failure; an answer is made when
/// its request comes, and while held it is sent only once the test lets it go.
private actor ChangingAccount: HTTPTransport {
    private(set) var asks = 0
    private var goal = 2000
    private var status = 200
    private var holding = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    static func account(goal: Int) -> String {
        #"{"id":2,"name":"Sam","role":"user","calorie_goal":\#(goal),"has_password":true,"needs_consent":false,"ai_needs_email":false}"#
    }

    func change(goal: Int) { self.goal = goal }
    func fail(status: Int) { self.status = status }
    func hold() { holding = true }

    func release() {
        holding = false
        for one in waiting { one.resume() }
        waiting = []
    }

    /// Until that many requests have come, or 10 seconds.
    func waitForAsks(_ count: Int) async throws {
        for _ in 0..<1000 where asks < count {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(asks, count)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, url.path == "/api/me" else { throw URLError(.badURL) }
        asks += 1
        let body = status == 200 ? #"{"user":\#(Self.account(goal: goal))}"# : #"{"error":"Please sign in."}"#
        let answer = HTTPURLResponse(
            url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"]
        )!
        if holding {
            await withCheckedContinuation { waiting.append($0) }
        }
        return (Data(body.utf8), answer)
    }
}

/// Whether the model's account was ever set after this was made.
@MainActor
private final class AccountWatch {
    private(set) var changed = false

    init(_ model: AppModel) {
        withObservationTracking {
            _ = model.user
        } onChange: { [weak self] in
            MainActor.assumeIsolated { self?.changed = true }
        }
    }
}

/// A token kept from before this launch, as the Keychain keeps one, or one new to it, as a Debug build's
/// SNAPLOG_TOKEN is.
private struct KeptToken: TokenStore {
    let outlivesTheLaunch: Bool
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}
