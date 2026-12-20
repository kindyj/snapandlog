import Foundation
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
        try await model.deleteAccount(.post("/api/me/delete/apple", json: AppleDeleteBody(identityToken: "fake:pat:x", nonce: "n")))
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

    private func client(_ server: AccountStandIn, _ tokens: KeptToken) -> APIClient {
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
    private let user = #"{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":null,"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}"#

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

/// A token kept from before this launch, as the Keychain keeps one, or one new to it, as a Debug build's
/// SNAPLOG_TOKEN is.
private struct KeptToken: TokenStore {
    let outlivesTheLaunch: Bool
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}
