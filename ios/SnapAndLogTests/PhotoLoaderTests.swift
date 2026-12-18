import Foundation
import SnapLogCore
import XCTest

/// PhotoLoader with a stand-in server and a folder of its own: a photo is fetched once, and one asked
/// for before `clear()`, or for an account signed out while it was on its way, is kept nowhere. This
/// target compiles PhotoLoader.swift itself (ios/project.yml).
final class PhotoLoaderTests: XCTestCase {
    private let path = "/api/meals/7/thumb?v=AbC-_123xyz09876"
    private let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x80, 0xFE, 0xFF, 0xD9])

    func testAPhotoIsFetchedOnceUntilClear() async throws {
        let server = PhotoStandIn(photo: jpeg)
        let place = newFolder()
        let loader = PhotoLoader(client: client(server), folder: place)

        let first = try await loader.photo(at: path)
        let again = try await loader.photo(at: path)
        XCTAssertEqual(first, jpeg)
        XCTAssertEqual(again, jpeg)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 1, "the second came from memory")
        XCTAssertEqual(files(in: place).count, 1, "kept on disk")

        loader.clear()
        let afterClear = try await loader.photo(at: path)
        XCTAssertEqual(afterClear, jpeg)
        let refetched = await server.photos
        XCTAssertEqual(refetched, 2, "clear() forgot it, in memory and on disk")
    }

    func testAPhotoAskedForBeforeClearIsKeptNowhere() async throws {
        let server = PhotoStandIn(photo: jpeg)
        let place = newFolder()
        let loader = PhotoLoader(client: client(server), folder: place)
        await server.whileNextIsOut { loader.clear() }

        do {
            _ = try await loader.photo(at: path)
            XCTFail("a photo asked for before clear() was handed over")
        } catch {
            XCTAssertTrue(error is CancellationError, "\(error)")
        }
        XCTAssertEqual(files(in: place), [], "nothing on disk")
        _ = try await loader.photo(at: path)
        let fetched = await server.photos
        XCTAssertEqual(fetched, 2, "nothing in memory either")
    }

    func testAPhotoForAnAccountSignedOutWhileItWasOutIsKeptNowhere() async throws {
        let server = PhotoStandIn(photo: jpeg)
        let place = newFolder()
        let api = client(server)
        let loader = PhotoLoader(client: api, folder: place)
        await server.whileNextIsOut { await api.signOut().value }

        do {
            _ = try await loader.photo(at: path)
            XCTFail("a photo for an account signed out was handed over")
        } catch {
            XCTAssertTrue(error is StaleAnswer, "\(error)")
        }
        XCTAssertEqual(files(in: place), [], "nothing on disk")
    }

    // MARK: - Helpers

    private func client(_ server: PhotoStandIn) -> APIClient {
        APIClient(baseURL: URL(string: "http://127.0.0.1:9")!, appVersion: "1.0", transport: server, tokens: StandInToken())
    }

    /// A folder no other test uses, in the simulator's temporary folder.
    private func newFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("PhotoLoaderTests-\(UUID().uuidString)", isDirectory: true)
    }

    private func files(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }
}

/// Answers a photo's request with the photo and a sign-out's with `{ ok: true }`, and counts the photos
/// it sent.
private actor PhotoStandIn: HTTPTransport {
    private let photo: Data
    private(set) var photos = 0
    /// Runs once, while the next photo is out, before it is answered.
    private var whileOut: (@Sendable () async -> Void)?

    init(photo: Data) {
        self.photo = photo
    }

    func whileNextIsOut(_ run: @escaping @Sendable () async -> Void) {
        whileOut = run
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        if url.path == "/api/logout" {
            return (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!)
        }
        photos += 1
        if let run = whileOut {
            whileOut = nil
            await run()
        }
        return (photo, HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "image/jpeg"])!)
    }
}

private struct StandInToken: TokenStore {
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}
