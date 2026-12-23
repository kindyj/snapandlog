import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// Settings' two downloads (AccountDownload; #31, C9), against `startDownload` and the "Your data" card in
// public/app.js: the words for each refusal, the file's name from the server's header, and whether a file
// is whole; and the client's `download`, which keeps a success in a file and reads a refusal as any other
// request's. The answers are the server's own (printed on 2026-12-22 by `createApp` run in memory, asked as
// the app asks, with one meal and its photo; SnapAndLogUITests/Fixtures/download-answers has them too).

private let usedUp = #"{"error":"You have downloaded your photos 3 times today, which is the most for one day. You can download them again after 00:00 UTC. Your data download is not limited."}"#
private let dataBusy = #"{"error":"Your data is already being prepared. Wait for that download to finish."}"#
private let photosBusy = #"{"error":"Your photos are already being prepared. Wait for that download to finish."}"#
private let tooMany = #"{"error":"There are too many photos for one download."}"#
private let unreachable = #"{"error":"Your photos could not be fetched just now. Please try again in a few minutes."}"#
private let wentWrong = "Something went wrong on the server. Try again."

/// 2026-12-22 20:00 UTC, when the answers were printed.
private let now = Date(timeIntervalSince1970: 1_797_969_600)

/// What the card says for an answer. `when` writes the seconds since 1970, so the time worked out shows.
private func said(_ download: AccountDownload, _ status: Int, _ body: String, retryAfter: String? = nil) -> String? {
    guard let error = APIError.from(status: status, body: Data(body.utf8), retryAfter: retryAfter) else { return "no error" }
    return said(download, error)
}

private func said(_ download: AccountDownload, _ error: any Error) -> String? {
    download.refusal(error, now: now) { "\(Int($0.timeIntervalSince1970))" }
}

@Test func theCardsWordsAndRequests() {
    #expect(AccountDownload.title == "Your data")
    #expect(AccountDownload.allCases.map(\.button) == ["Download my data", "Download my photos"])
    #expect(AccountDownload.allCases.map(\.note) == [
        "A file of your meals and foods, weigh-ins, goal settings, saved barcodes and AI use.",
        "A ZIP file with each meal photo as a picture. It can be big, so use Wi-Fi.",
    ])
    #expect(AccountDownload.allCases.map(\.stopNote) == [
        nil, "If you stop it, or it is cut off, it still counts as one of today's 3 photo downloads.",
    ])
    #expect(AccountDownload.allCases.map(\.request) == [.get("/api/export"), .get("/api/export/photos")])
}

@Test func eachRefusalIsSaidInThePagesWords() {
    // Four hours to midnight UTC.
    #expect(said(.photos, 429, usedUp, retryAfter: "14400")
        == "You have used today's photo downloads. You can download them again after 1797984000. Your data download is not limited.")
    #expect(said(.data, 429, dataBusy) == "Your data is already being prepared. Wait for that download to finish.")
    #expect(said(.photos, 429, photosBusy) == "Your photos are already being prepared. Wait for that download to finish.")
    // `Number(...) || 0`: a wait of none is a download under way.
    #expect(said(.photos, 429, photosBusy, retryAfter: "0") == "Your photos are already being prepared. Wait for that download to finish.")
    #expect(said(.photos, 413, tooMany) == "There are too many photos for one download.")
    #expect(said(.data, 500, #"{"error":"Something went wrong on the server."}"#) == wentWrong)
    #expect(said(.data, 502, "<html>Bad gateway</html>") == wentWrong)
    #expect(said(.photos, 403, #"{"error":"Photos can only be downloaded from Snap and Log itself."}"#) == wentWrong)
    #expect(said(.data, APIError.unreadable(status: 200)) == wentWrong)
    #expect(said(.data, APIError.noConnection) == "No connection to the server.")
}

@Test func aFailureThePageCannotMeet() {
    #expect(said(.photos, 503, unreachable) == "Your photos could not be fetched just now. Please try again in a few minutes.")
    #expect(said(.data, 503, "<html>Unavailable</html>") == wentWrong)
    #expect(said(.data, DownloadFailure.cutOff) == "The download was cut off before it finished, so nothing was kept. Try again.")
    #expect(said(.photos, DownloadFailure.cutOff)
        == "The download was cut off before it finished, so nothing was kept. It still counts as one of today's 3 photo downloads. Try again.")
    #expect(said(.photos, DownloadFailure.notWritten)
        == "The file could not be saved on this phone. Check that the phone has free space, then try again.")
}

@Test func nothingIsSaidWhenAnotherScreenSaysItOrThePersonStoppedIt() {
    #expect(said(.data, 401, #"{"error":"Please sign in."}"#) == nil)
    #expect(said(.data, 426, #"{"error":"Too old.","app_too_old":true,"min_app_version":"2.0"}"#) == nil)
    #expect(said(.data, StaleAnswer()) == nil)
    #expect(said(.photos, CancellationError()) == nil)
}

@Test func theFilesNameIsTheServers() {
    #expect(AccountDownload.fileName(#"attachment; filename="snapandlog-export-2026-12-22.json""#) == "snapandlog-export-2026-12-22.json")
    #expect(AccountDownload.fileName(#"attachment; filename="snapandlog-photos-2026-12-22.zip""#) == "snapandlog-photos-2026-12-22.zip")
    let refused: [String?] = [
        nil, "", "attachment", "inline", #"attachment; filename=""#, #"attachment; filename="""#,
        #"attachment; filename="../export.json""#, #"attachment; filename="a/b.json""#, #"attachment; filename=".hidden""#,
        #"attachment; filename="a b.json""#, #"attachment; filename="a.json"; filename*=UTF-8''b.json"#,
        "attachment; filename=\"\(String(repeating: "a", count: 101))\"",
    ]
    for header in refused {
        #expect(AccountDownload.fileName(header) == nil, "\(header ?? "nil")")
    }
}

// ---- whole or cut off

private func newFile() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("AccountDownloadTests-\(UUID().uuidString)")
}

private func isWhole(_ download: AccountDownload, _ bytes: Data) throws -> Bool {
    let file = newFile()
    try bytes.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    return try download.isWhole(file)
}

/// A ZIP's end record for a list of files `size` long that starts at `offset`.
private func endRecord(size: UInt8, offset: UInt8) -> Data {
    Data([0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 1, 0, 1, 0, size, 0, 0, 0, offset, 0, 0, 0, 0, 0])
}

@Test func onlyAFileWithItsEndIsWhole() throws {
    let json = Data((#"{"format":"snapandlog-export","meals":[{"foods":[]}]}"# + "\n").utf8)
    #expect(try isWhole(.data, json))
    for cut in 0..<json.count {
        #expect(try !isWhole(.data, json.prefix(cut)), "\(cut) bytes")
    }

    let zip = Data(repeating: 7, count: 12) + endRecord(size: 5, offset: 7)
    #expect(try isWhole(.photos, zip))
    for cut in 0..<zip.count {
        #expect(try !isWhole(.photos, zip.prefix(cut)), "\(cut) bytes")
    }
    // An account with no photo is sent a ZIP of nothing.
    #expect(try isWhole(.photos, endRecord(size: 0, offset: 0)))
    // An end record that does not add up to the file: a piece in the middle is missing.
    #expect(try !isWhole(.photos, Data(repeating: 7, count: 11) + endRecord(size: 5, offset: 7)))
}

// ---- the client

/// Answers every download with one status, body and headers, and a sign-out with `{ ok: true }`.
private actor FileServer: HTTPTransport {
    private let status: Int
    private let body: Data
    private let headers: [String: String]
    private let failure: (any Error)?
    private(set) var sent: [URLRequest] = []
    private var whileOut: (@Sendable () async -> Void)?

    init(status: Int = 200, body: String = "{}\n", headers: [String: String] = [:], failure: (any Error)? = nil) {
        self.status = status
        self.body = Data(body.utf8)
        self.headers = headers
        self.failure = failure
    }

    func whileNextIsOut(_ run: @escaping @Sendable () async -> Void) {
        whileOut = run
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!)
    }

    func download(_ request: URLRequest, to file: URL) async throws -> HTTPURLResponse {
        sent.append(request)
        if let run = whileOut {
            whileOut = nil
            await run()
        }
        try body.write(to: file)
        if let failure { throw failure }
        return HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    }
}

private struct OneToken: TokenStore {
    func load() -> String? { "a-token" }
    func save(_ token: String?) throws {}
}

private actor SeenEvents {
    private(set) var seen: [APIEvent] = []
    func add(_ event: APIEvent) { seen.append(event) }
}

private let named = ["Content-Disposition": #"attachment; filename="snapandlog-export-2026-12-22.json""#]

private func client(_ server: FileServer, _ events: SeenEvents? = nil) async -> APIClient {
    let api = APIClient(baseURL: URL(string: "http://127.0.0.1:8080")!, appVersion: "1.0", transport: server, tokens: OneToken())
    if let events {
        await api.onEvent { await events.add($0) }
    }
    return api
}

private func exists(_ file: URL) -> Bool { FileManager.default.fileExists(atPath: file.path) }

@Test func aDownloadIsKeptInItsFileUnderTheServersName() async throws {
    let server = FileServer(headers: named)
    let file = newFile()
    defer { try? FileManager.default.removeItem(at: file) }

    #expect(try await client(server).download(AccountDownload.data.request, to: file) == "snapandlog-export-2026-12-22.json")
    #expect(try Data(contentsOf: file) == Data("{}\n".utf8))
    let sent = try #require(await server.sent.first)
    #expect(sent.httpMethod == "GET")
    #expect(sent.url?.absoluteString == "http://127.0.0.1:8080/api/export")
    #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer a-token")
    #expect(sent.value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0")
}

@Test func aRefusedDownloadIsReadAsAnyRefusalAndLeavesNoFile() async throws {
    let server = FileServer(status: 429, body: usedUp, headers: ["Retry-After": "14400"])
    let api = await client(server)
    let file = newFile()
    let error = await #expect(throws: APIError.self) { try await api.download(AccountDownload.photos.request, to: file) }
    #expect(error?.kind == .tooMany)
    #expect(error?.retryAfter == 14400)
    #expect(!exists(file))
}

@Test func aSuccessThatNamesNoFileIsNotOne() async throws {
    let api = await client(FileServer(body: "<html>Sign in to the Wi-Fi</html>"))
    let file = newFile()
    let error = await #expect(throws: APIError.self) { try await api.download(AccountDownload.data.request, to: file) }
    #expect(error?.kind == .unreadable)
    #expect(!exists(file))
}

@Test func aFourOhOneToADownloadEndsTheSession() async throws {
    let events = SeenEvents()
    let api = await client(FileServer(status: 401, body: #"{"error":"Please sign in."}"#), events)
    let file = newFile()
    let error = await #expect(throws: APIError.self) { try await api.download(AccountDownload.data.request, to: file) }
    #expect(error?.kind == .notSignedIn)
    #expect(await !api.isSignedIn)
    #expect(await events.seen == [.sessionEnded])
    #expect(!exists(file))
}

@Test func aFileForAnAccountSignedOutWhileItWasOutIsThrownAway() async throws {
    let server = FileServer(headers: named)
    let api = await client(server)
    await server.whileNextIsOut { await api.signOut().value }
    let file = newFile()
    await #expect(throws: StaleAnswer.self) { try await api.download(AccountDownload.data.request, to: file) }
    #expect(!exists(file))
}

@Test func aDownloadThatBreaksLeavesNoFileAndSaysWhy() async throws {
    let file = newFile()
    let lost = await client(FileServer(headers: named, failure: URLError(.networkConnectionLost)))
    let noConnection = await #expect(throws: APIError.self) { try await lost.download(AccountDownload.data.request, to: file) }
    #expect(noConnection == .noConnection)
    #expect(!exists(file))

    for failure in [DownloadFailure.notWritten, .cutOff] {
        let broken = await client(FileServer(headers: named, failure: failure))
        await #expect(throws: failure) { try await broken.download(AccountDownload.data.request, to: file) }
        #expect(!exists(file))
    }

    let stopped = await client(FileServer(headers: named, failure: CancellationError()))
    await #expect(throws: CancellationError.self) { try await stopped.download(AccountDownload.data.request, to: file) }
    #expect(!exists(file))
}
