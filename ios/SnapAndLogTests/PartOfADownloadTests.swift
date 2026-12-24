import Foundation
import Network
import SnapLogCore
import XCTest

/// Where the part of a download that has arrived is, and that it goes (#31, C9): the real
/// `URLSessionTransport` against a server on 127.0.0.1 that sends the start of a file and then waits. This
/// target compiles both files itself (ios/project.yml).
final class PartOfADownloadTests: XCTestCase {
    /// Lost part-way: the part is in the download's own folder while it comes, nothing is in a file of the
    /// system's, and once the connection is lost there is nothing.
    @MainActor
    func testAConnectionLostPartWayLeavesNothing() async throws {
        let server = try await HalfAFile.started()
        let place = newFolder()
        let downloads = AccountDownloads(api: client(server), folder: place)
        let fetch = Task { await downloads.fetch(.photos) }
        await waitForThePart(in: place)
        XCTAssertEqual(systemBytes(), 0, "the system keeps a part of its own")

        server.cut()
        let file = await fetch.value
        XCTAssertNil(file)
        XCTAssertEqual(downloads.failure, AccountDownload.photos.cutOff)
        XCTAssertEqual(bytes(in: place), 0)
        XCTAssertEqual(systemBytes(), 0)
    }

    @MainActor
    func testStoppingItLeavesNothing() async throws {
        let server = try await HalfAFile.started()
        defer { server.cut() }
        let place = newFolder()
        let downloads = AccountDownloads(api: client(server), folder: place)
        let fetch = Task { await downloads.fetch(.photos) }
        await waitForThePart(in: place)

        downloads.stop()
        let file = await fetch.value
        XCTAssertNil(file)
        XCTAssertNil(downloads.failure)
        XCTAssertEqual(bytes(in: place), 0)
        XCTAssertEqual(systemBytes(), 0)
    }

    /// Signing out and deleting the account, each with a download part-way, in the app's own folder.
    @MainActor
    func testThePartGoesWithTheAccount() async throws {
        let server = try await HalfAFile.started()
        defer { server.cut() }
        let place = AccountDownloads.defaultFolder
        let ends: [(String, @MainActor (AppModel) async throws -> Void)] = [
            ("signed out", { await $0.signOut() }),
            ("deleted", {
                try await $0.deleteAccount(.post("/api/me/delete/apple", json: AppleDeleteBody(identityToken: "fake:pat:x", nonce: "n", authorizationCode: nil)))
            }),
        ]
        for (name, end) in ends {
            let model = AppModel(api: client(server), photoFolder: newFolder())
            model.downloads.clear()
            let fetch = Task { await model.downloads.fetch(.photos) }
            await waitForThePart(in: place)
            try await end(model)
            let file = await fetch.value
            XCTAssertNil(file, name)
            XCTAssertEqual(bytes(in: place), 0, name)
            XCTAssertEqual(systemBytes(), 0, name)
        }
    }

    /// The app was closed part-way: the part is still there, and goes at the next launch, or when a download
    /// starts, which leaves a file still offered.
    @MainActor
    func testAPartLeftByAClosedAppGoes() async throws {
        let server = try await HalfAFile.started()
        defer { server.cut() }
        let app = AccountDownloads.defaultFolder
        try leaveAPart(in: app)
        await AppModel(api: client(server), photoFolder: newFolder()).start()
        XCTAssertEqual(bytes(in: app), 0, "the next launch kept it")

        let place = newFolder()
        let downloads = AccountDownloads(api: client(server), folder: place)
        let fetched = await downloads.fetch(.data)
        let file = try XCTUnwrap(fetched)
        let left = try leaveAPart(in: place)
        let fetch = Task { await downloads.fetch(.photos) }
        await waitForThePart(in: place)
        XCTAssertFalse(FileManager.default.fileExists(atPath: left.path), "a new download kept it")
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the file offered is gone")
        downloads.stop()
        _ = await fetch.value
    }

    // MARK: - Helpers

    private func client(_ server: HalfAFile) -> APIClient {
        APIClient(
            baseURL: server.address, appVersion: "1.0",
            transport: URLSessionTransport(session: URLSessionTransport.makeSession()), tokens: SomeToken()
        )
    }

    private func newFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("PartOfADownloadTests-\(UUID().uuidString)", isDirectory: true)
    }

    @discardableResult
    private func leaveAPart(in place: URL) throws -> URL {
        let folder = place.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let part = folder.appendingPathComponent("arrived")
        try Data(repeating: 7, count: 100).write(to: part)
        return part
    }

    @MainActor
    private func waitForThePart(in place: URL) async {
        let deadline = Date().addingTimeInterval(20)
        while bytes(in: place) < HalfAFile.part, Date() < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertGreaterThanOrEqual(bytes(in: place), HalfAFile.part, "the part that arrived is not in the folder")
    }

    /// How much the files in the folder and its folders hold.
    private func bytes(in place: URL) -> Int {
        (FileManager.default.subpaths(atPath: place.path) ?? []).reduce(0) { sum, name in
            let about = try? FileManager.default.attributesOfItem(atPath: place.appendingPathComponent(name).path)
            guard about?[.type] as? FileAttributeType == .typeRegular else { return sum }
            return sum + (about?[.size] as? Int ?? 0)
        }
    }

    /// How much is in the files a URLSession download task writes to, which stay when it breaks or is
    /// cancelled. (The system makes an empty one of its own accord.)
    private func systemBytes() -> Int {
        let tmp = FileManager.default.temporaryDirectory
        return ((try? FileManager.default.contentsOfDirectory(atPath: tmp.path)) ?? [])
            .filter { $0.hasPrefix("CFNetworkDownload") }
            .reduce(0) { sum, name in
                let about = try? FileManager.default.attributesOfItem(atPath: tmp.appendingPathComponent(name).path)
                return sum + (about?[.size] as? Int ?? 0)
            }
    }
}

/// A server on 127.0.0.1: the photos are the first `part` bytes of a longer file and then nothing, until
/// `cut()` breaks the connection; the data is a whole file; anything else is `{"ok":true}`.
private final class HalfAFile: @unchecked Sendable {
    static let part = 300_000
    private let listener: NWListener
    private let queue = DispatchQueue(label: "HalfAFile")
    private let lock = NSLock()
    private var connections: [NWConnection] = []

    var address: URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")! }

    static func started() async throws -> HalfAFile {
        let server = try HalfAFile()
        let deadline = Date().addingTimeInterval(20)
        while (server.listener.port?.rawValue ?? 0) == 0 {
            guard Date() < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(20))
        }
        return server
    }

    private init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [self] connection in
            lock.withLock { connections.append(connection) }
            connection.start(queue: queue)
            read(connection, Data())
        }
        listener.start(queue: queue)
    }

    /// Breaks every connection and takes no more.
    func cut() {
        listener.newConnectionHandler = nil
        listener.cancel()
        for connection in lock.withLock({ connections }) { connection.forceCancel() }
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 << 10) { [self] data, _, ended, error in
            let head = before + (data ?? Data())
            guard head.range(of: Data("\r\n\r\n".utf8)) != nil else {
                if !ended, error == nil { read(connection, head) }
                return
            }
            answer(connection, String(decoding: head.prefix { $0 != 13 }, as: UTF8.self))
        }
    }

    private func answer(_ connection: NWConnection, _ line: String) {
        func send(_ headers: String, _ body: Data, length: Int) {
            let head = "HTTP/1.1 200 OK\r\n\(headers)Content-Length: \(length)\r\nConnection: close\r\n\r\n"
            connection.send(content: Data(head.utf8) + body, completion: .contentProcessed { _ in })
        }
        if line.hasPrefix("GET /api/export/photos ") {
            send(
                "Content-Type: application/zip\r\nContent-Disposition: attachment; filename=\"snapandlog-photos-2026-12-22.zip\"\r\n",
                Data(repeating: 7, count: Self.part), length: Self.part * 10
            )
        } else if line.hasPrefix("GET /api/export ") {
            let json = Data("{\"meals\":[]}\n".utf8)
            send(
                "Content-Type: application/json\r\nContent-Disposition: attachment; filename=\"snapandlog-export-2026-12-22.json\"\r\n",
                json, length: json.count
            )
        } else {
            let ok = Data(#"{"ok":true}"#.utf8)
            send("Content-Type: application/json\r\n", ok, length: ok.count)
        }
    }
}

private struct SomeToken: TokenStore {
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}
