import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// APIClient.sendForBody: a meal's photo comes back as it was sent, on the path every request takes, so
// the request carries the same headers, a failure is read the same way, a 401 ends the session, and a
// photo for an account the client let go of while it was out is thrown away (APIClientTests).

/// Answers a photo's request with one status and body, and a sign-out's with `{ ok: true }`, and keeps
/// the requests.
private actor PhotoServer: HTTPTransport {
    private let status: Int
    private let body: Data
    private(set) var sent: [URLRequest] = []
    /// Runs once, while the next request is out, before it is answered.
    private var whileOut: (@Sendable () async -> Void)?

    init(status: Int, body: Data) {
        self.status = status
        self.body = body
    }

    func whileNextIsOut(_ run: @escaping @Sendable () async -> Void) {
        whileOut = run
    }

    var paths: [String] { sent.map { $0.url?.path ?? "" } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        sent.append(request)
        if request.url?.path == "/api/logout" {
            return (Data(#"{"ok":true}"#.utf8), Self.answer(request, status: 200, type: "application/json"))
        }
        if let run = whileOut {
            whileOut = nil
            await run()
        }
        return (body, Self.answer(request, status: status, type: status == 200 ? "image/jpeg" : "application/json"))
    }

    private static func answer(_ request: URLRequest, status: Int, type: String) -> HTTPURLResponse {
        HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!
    }
}

private struct OneToken: TokenStore {
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}

/// The events the client sent, in order.
private actor SeenEvents {
    private(set) var seen: [APIEvent] = []
    func add(_ event: APIEvent) { seen.append(event) }
}

private let photoPath = "/api/meals/7/thumb?v=AbC-_123xyz09876"
// A JPEG's first bytes and some that are not text in any encoding.
private let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x80, 0xFE, 0xFF, 0xD9])

private func client(_ server: PhotoServer) -> APIClient {
    APIClient(baseURL: URL(string: "http://127.0.0.1:8080")!, appVersion: "1.0", transport: server, tokens: OneToken())
}

@Test func aPhotoComesBackAsItWasSent() async throws {
    let server = PhotoServer(status: 200, body: jpeg)
    let api = client(server)

    #expect(try await api.sendForBody(.get(photoPath)) == jpeg)
    let sent = try #require(await server.sent.first)
    #expect(sent.url?.absoluteString == "http://127.0.0.1:8080/api/meals/7/thumb?v=AbC-_123xyz09876")
    #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer a-token")
    #expect(sent.value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0")
}

@Test func aPhotoThatIsNotThereIsTheServersRefusal() async throws {
    // What the thumb route answers for a tag that is not the meal's photo.
    let server = PhotoServer(status: 404, body: Data(#"{"error":"No photo."}"#.utf8))
    let api = client(server)

    let error = await #expect(throws: APIError.self) { try await api.sendForBody(.get(photoPath)) }
    #expect(error?.kind == .refused)
    #expect(error?.message == "No photo.")
}

@Test func aPhotoForAnAccountSignedOutWhileItWasOutIsThrownAway() async throws {
    let server = PhotoServer(status: 200, body: jpeg)
    let api = client(server)
    let events = SeenEvents()
    await api.onEvent { await events.add($0) }
    await server.whileNextIsOut { await api.signOut().value }

    await #expect(throws: StaleAnswer.self) { try await api.sendForBody(.get(photoPath)) }
    #expect(await server.paths == ["/api/meals/7/thumb", "/api/logout"])
    #expect(await !api.isSignedIn)
    #expect(await events.seen.isEmpty)
}

@Test func aFourOhOneToAPhotoEndsTheSessionAsAnyRequestsDoes() async throws {
    let server = PhotoServer(status: 401, body: Data(#"{"error":"Please sign in."}"#.utf8))
    let api = client(server)
    let events = SeenEvents()
    await api.onEvent { await events.add($0) }

    let error = await #expect(throws: APIError.self) { try await api.sendForBody(.get(photoPath)) }
    #expect(error?.kind == .notSignedIn)
    #expect(await !api.isSignedIn)
    #expect(await events.seen == [.sessionEnded])
}
