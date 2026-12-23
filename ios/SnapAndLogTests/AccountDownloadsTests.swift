import Foundation
import SnapLogCore
import XCTest

/// Settings' downloads (AccountDownloads; #31, C9) with a stand-in server and a folder of their own: a file
/// is offered once it is whole and goes when it is saved; one cut off, stopped or refused leaves nothing;
/// one at a time; and nothing of an account outlives it. This target compiles AccountDownloads.swift
/// itself (ios/project.yml).
final class AccountDownloadsTests: XCTestCase {
    private let json = Data("{\"meals\":[]}\n".utf8)

    @MainActor
    func testAWholeFileIsOfferedUnderTheServersNameUntilItIsSaved() async throws {
        let place = newFolder()
        let downloads = make(FileStandIn(json), place)

        let fetched = await downloads.fetch(.data)
        let file = try XCTUnwrap(fetched)
        XCTAssertEqual(file.lastPathComponent, "snapandlog-export-2026-12-22.json")
        XCTAssertEqual(try Data(contentsOf: file), json)
        XCTAssertEqual(downloads.ready, [.data: file])
        XCTAssertNil(downloads.running)
        XCTAssertNil(downloads.failure)

        // Made again, it takes the first one's place.
        let again = await downloads.fetch(.data)
        XCTAssertNotEqual(try XCTUnwrap(again), file)
        XCTAssertEqual(files(in: place), ["snapandlog-export-2026-12-22.json"])

        downloads.finished(.data)
        XCTAssertEqual(downloads.ready, [:])
        XCTAssertEqual(files(in: place), [])
    }

    @MainActor
    func testAFileCutOffIsNeverOffered() async {
        let place = newFolder()
        let downloads = make(FileStandIn(json.dropLast(3)), place)
        let file = await downloads.fetch(.data)
        XCTAssertNil(file)
        XCTAssertEqual(downloads.ready, [:])
        XCTAssertEqual(downloads.failure, AccountDownload.data.cutOff)
        XCTAssertEqual(files(in: place), [])
    }

    /// While one is out, no second is sent; stopped, it says and leaves nothing, though its answer comes.
    @MainActor
    func testOneAtATimeAndAStoppedOneLeavesNothing() async {
        let place = newFolder()
        let server = FileStandIn(json)
        let downloads = make(server, place)
        await server.whileNextIsOut {
            await MainActor.run { XCTAssertEqual(downloads.running, .data) }
            let second = await downloads.fetch(.photos)
            XCTAssertNil(second)
            await downloads.stop()
            await MainActor.run { XCTAssertNil(downloads.running) }
        }
        let file = await downloads.fetch(.data)
        XCTAssertNil(file)
        let asked = await server.asked
        XCTAssertEqual(asked, ["/api/export"])
        XCTAssertEqual(downloads.ready, [:])
        XCTAssertNil(downloads.failure)
        XCTAssertEqual(files(in: place), [])
    }

    /// Signing out forgets the files kept and the one on its way, and so does the next launch.
    @MainActor
    func testNothingOutlivesTheAccount() async throws {
        let server = FileStandIn(json)
        let place = newFolder()
        let downloads = make(server, place)
        _ = await downloads.fetch(.data)
        XCTAssertEqual(files(in: place).count, 1)
        await server.whileNextIsOut { await downloads.clear() }
        let late = await downloads.fetch(.data)
        XCTAssertNil(late)
        XCTAssertEqual(downloads.ready, [:])
        XCTAssertEqual(files(in: place), [])

        // The model's own, in the app's folder: what an earlier launch left goes, and what this one has at
        // its sign-out.
        let left = AccountDownloads.defaultFolder.appendingPathComponent("earlier", isDirectory: true)
        try FileManager.default.createDirectory(at: left, withIntermediateDirectories: true)
        let model = AppModel(api: client(FileStandIn(json)), photoFolder: newFolder())
        await model.start()
        XCTAssertFalse(FileManager.default.fileExists(atPath: left.path), "an earlier launch's file is still there")
        let fetched = await model.downloads.fetch(.data)
        let file = try XCTUnwrap(fetched)
        await model.signOut()
        XCTAssertEqual(model.downloads.ready, [:])
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), "the file outlived the sign-out")
    }

    // MARK: - Helpers

    @MainActor
    private func make(_ server: FileStandIn, _ place: URL) -> AccountDownloads {
        AccountDownloads(api: client(server), folder: place)
    }

    private func client(_ server: FileStandIn) -> APIClient {
        APIClient(baseURL: URL(string: "http://127.0.0.1:9")!, appVersion: "1.0", transport: server, tokens: StandInToken())
    }

    private func newFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("AccountDownloadsTests-\(UUID().uuidString)", isDirectory: true)
    }

    /// The names of the files in the folder and its folders.
    private func files(in place: URL) -> [String] {
        (FileManager.default.subpaths(atPath: place.path) ?? []).filter {
            var isFolder: ObjCBool = false
            FileManager.default.fileExists(atPath: place.appendingPathComponent($0).path, isDirectory: &isFolder)
            return !isFolder.boolValue
        }
        .map { ($0 as NSString).lastPathComponent }
    }
}

/// Answers a download with the bytes, named as the server names the data file, and everything else with
/// a 503, which says nothing of the sign-in.
private actor FileStandIn: HTTPTransport {
    private let bytes: Data
    private(set) var asked: [String] = []
    /// Runs once, while the next download is out, before it is answered.
    private var whileOut: (@Sendable () async -> Void)?

    init(_ bytes: Data) {
        self.bytes = bytes
    }

    func whileNextIsOut(_ run: @escaping @Sendable () async -> Void) {
        whileOut = run
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        return (Data(), HTTPURLResponse(url: url, statusCode: 503, httpVersion: "HTTP/1.1", headerFields: nil)!)
    }

    func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse {
        guard let url = request.url else { throw URLError(.badURL) }
        asked.append(url.path)
        if let run = whileOut {
            whileOut = nil
            await run()
        }
        try bytes.write(to: file)
        return HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Disposition": #"attachment; filename="snapandlog-export-2026-12-22.json""#]
        )!
    }
}

private struct StandInToken: TokenStore {
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}
