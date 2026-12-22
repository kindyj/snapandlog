import Foundation
import Network

/// The UI tests' stand-in for the server: HTTP/1.1 on 127.0.0.1, at a port the system chooses, inside the
/// test runner's process. It answers from the fixture files of the scenarios it was given, or from answers
/// a test sets in code, and records every request so a test can check what the app sent.
/// docs/ios.md, "Writing a UI test with canned answers", has the recipe and the fixture naming rule.
///
/// Every answer says `Connection: close` and the connection is closed after it, so each request comes on a
/// connection of its own. A request with no answer gets a 500 naming the fixture file it lacks, and the
/// test fails with that name at its end (`ScreenshotTestCase.startServer`).
///
/// Its state is behind `lock`; the network callbacks run on `queue`. So it is safe to share between the
/// test's thread and the network's, which the compiler cannot see through NWListener.
final class StubServer: @unchecked Sendable {
    /// The largest request body read, in bytes. A photo upload is base64 JSON, a few MB.
    static let maxBody = 32 << 20

    /// The scenario folders under Fixtures/ that answer, searched in this order.
    let scenarios: [String]
    private let fixtures: URL

    private let queue = DispatchQueue(label: "StubServer")
    private let lock = NSLock()
    private var listener: NWListener?
    private var listenerFailure: String?
    private var boundPort: UInt16 = 0
    private var connections: [ObjectIdentifier: StubConnection] = [:]
    private var recorded: [RecordedRequest] = []
    private var sent: [SentAnswer] = []
    private var answers: [String: [StubAnswer]] = [:]
    private var problems: [String] = []

    /// Checks that every scenario has a folder; it does not listen until `start()`.
    init(scenarios: [String]) throws {
        self.scenarios = scenarios
        fixtures = try Self.fixturesFolder()
        for scenario in scenarios {
            var isFolder: ObjCBool = false
            let path = fixtures.appending(path: scenario).path(percentEncoded: false)
            guard FileManager.default.fileExists(atPath: path, isDirectory: &isFolder), isFolder.boolValue else {
                throw StubServerError("No scenario \(scenario): there is no folder ios/SnapAndLogUITests/Fixtures/\(scenario)")
            }
        }
    }

    /// The Fixtures folder copied into the test bundle (a folder reference in project.yml).
    static func fixturesFolder() throws -> URL {
        guard let url = Bundle(for: StubServer.self).url(forResource: "Fixtures", withExtension: nil) else {
            throw StubServerError("The test bundle has no Fixtures folder: see the UI test target's sources in ios/project.yml")
        }
        return url
    }

    // MARK: Listening

    /// Listens on 127.0.0.1 at a port the system chooses, and returns once it is ready.
    func start() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        let settled = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                settled.signal()
            case .failed(let error):
                self.lock.withLock { self.listenerFailure = "\(error)" }
                settled.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        lock.withLock { self.listener = listener }
        listener.start(queue: queue)
        guard settled.wait(timeout: .now() + 10) == .success else {
            stop()
            throw StubServerError("The stand-in server was not listening after 10 s")
        }
        if let failure = lock.withLock({ listenerFailure }) {
            stop()
            throw StubServerError("The stand-in server could not listen: \(failure)")
        }
        guard let port = listener.port?.rawValue, port != 0 else {
            stop()
            throw StubServerError("The stand-in server is listening on no port")
        }
        lock.withLock { boundPort = port }
    }

    /// What the app is given in SNAPLOG_BASE_URL.
    var baseURL: String {
        "http://127.0.0.1:\(lock.withLock { boundPort })"
    }

    /// Stops listening and closes every connection. Safe to call more than once.
    func stop() {
        let (listener, open): (NWListener?, [StubConnection]) = lock.withLock {
            let taken = (self.listener, Array(connections.values))
            self.listener = nil
            connections = [:]
            return taken
        }
        listener?.cancel()
        // On the queue, where each connection's own callbacks run.
        queue.async {
            for connection in open { connection.close() }
        }
    }

    private func accept(_ connection: NWConnection) {
        let handler = StubConnection(connection: connection, server: self)
        lock.withLock { connections[ObjectIdentifier(handler)] = handler }
        handler.start(on: queue)
    }

    fileprivate func forget(_ handler: StubConnection) {
        _ = lock.withLock { connections.removeValue(forKey: ObjectIdentifier(handler)) }
    }

    // MARK: Answers set in code

    /// Answers `method` and `target` (a path, with a query or without) with these answers in turn, each
    /// once, and then the last one for every later request. It replaces answers set before for the same
    /// route, and comes before any fixture file. Without a query it also answers the path with any query.
    func answer(_ method: String, _ target: String, _ answers: StubAnswer...) {
        precondition(!answers.isEmpty, "Give at least one answer")
        let name = FixtureName.of(method: method, target: target)
        lock.withLock { self.answers[name] = answers }
    }

    // MARK: What the app sent

    /// Every request received so far, in the order they came.
    var requests: [RecordedRequest] {
        lock.withLock { recorded }
    }

    /// The requests received so far for this method and path, whatever their query.
    func requests(_ method: String, _ path: String) -> [RecordedRequest] {
        requests.filter { $0.method == method && $0.path == path }
    }

    /// The first request for this method and path, waiting up to `timeout` seconds for it to come. Nil if
    /// none came.
    func waitForRequest(_ method: String, _ path: String, timeout: TimeInterval = 10) -> RecordedRequest? {
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            if let found = requests(method, path).first { return found }
            if Date() >= deadline { return nil }
            Thread.sleep(forTimeInterval: 0.05)
        }
    }

    /// Every answer the stand-in has finished handing to the network, in that order, with the request it
    /// answered. A request is answered once its answer is here: compare with `requests` (`waitForAnswers`).
    var answered: [SentAnswer] {
        lock.withLock { sent }
    }

    /// Waits up to `timeout` seconds for every request received to have its answer sent, and gives back
    /// the answers. Fewer than `requests` after the wait means one was received and never answered.
    func waitForAnswers(timeout: TimeInterval = 10) -> [SentAnswer] {
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            let (asked, done) = lock.withLock { (recorded.count, sent) }
            if done.count >= asked || Date() >= deadline { return done }
            Thread.sleep(forTimeInterval: 0.05)
        }
    }

    /// What went wrong so far: a request with no answer, an unreadable fixture, a request that could not be
    /// read. `ScreenshotTestCase` fails the test with each of these at its end.
    var failures: [String] {
        lock.withLock { problems }
    }

    fileprivate func didSend(_ answer: StubAnswer, to request: RecordedRequest) {
        lock.withLock { sent.append(SentAnswer(method: request.method, target: request.target, status: answer.status)) }
    }

    // MARK: Answering

    /// The answer to one request, which is recorded first. Answers set in code come first, then the
    /// scenarios' fixture files in order: in each, the file named for the whole request, then the one
    /// named for its path without the query.
    func respond(to request: RecordedRequest) -> StubAnswer {
        let exact = FixtureName.of(method: request.method, target: request.target)
        let names = request.query == nil ? [exact] : [exact, FixtureName.of(method: request.method, target: request.path)]
        let coded: StubAnswer? = lock.withLock {
            recorded.append(request)
            for name in names {
                guard var queued = answers[name], let first = queued.first else { continue }
                if queued.count > 1 {
                    queued.removeFirst()
                    answers[name] = queued
                }
                return first
            }
            return nil
        }
        if let coded { return coded }

        for scenario in scenarios {
            for name in names {
                let file = fixtures.appending(path: scenario).appending(path: name)
                guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { continue }
                do {
                    return try FixtureFile.read(file)
                } catch {
                    return fail("The fixture \(scenario)/\(name) cannot be read: \(error)")
                }
            }
        }
        let wanted = scenarios.isEmpty ? "(no scenario was given)" : scenarios.joined(separator: ", ")
        return fail("No fixture for \(request.method) \(request.target): add the file \"\(exact)\" to a scenario folder (\(wanted))")
    }

    /// Records a problem, says it in the log at once, and answers 500 with it.
    fileprivate func fail(_ problem: String, status: Int = 500) -> StubAnswer {
        lock.withLock { problems.append(problem) }
        print("StubServer: \(problem)")
        return .text(problem, status: status)
    }
}

struct StubServerError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

// MARK: - Requests and answers

/// One request as the stand-in server received it.
struct RecordedRequest: Sendable {
    struct Header: Sendable {
        let name: String
        let value: String
    }

    let method: String
    /// The path and query as sent, such as "/api/meals/recent?q=egg".
    let target: String
    let headers: [Header]
    let body: Data

    /// The target without its query.
    var path: String {
        String(target.prefix { $0 != "?" })
    }

    /// What follows the "?", or nil when there is none.
    var query: String? {
        target.firstIndex(of: "?").map { String(target[target.index(after: $0)...]) }
    }

    /// The first header of this name, in any case.
    func header(_ name: String) -> String? {
        headers.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }?.value
    }

    /// The body as UTF-8 text.
    var bodyText: String {
        String(decoding: body, as: UTF8.self)
    }
}

/// An answer the stand-in sent: the request's method and target, and the answer's status.
struct SentAnswer: Equatable, Sendable, CustomStringConvertible {
    let method: String
    let target: String
    let status: Int

    var description: String { "\(method) \(target) \(status)" }
}

/// One answer: a status, headers, and the body's bytes. `Content-Length` and `Connection: close` are
/// added when it is sent.
struct StubAnswer: Sendable {
    var status: Int
    var headers: [String: String]
    var body: Data
    /// How long the stand-in waits before it sends the answer, in seconds (`delayed(by:)`). The request
    /// is recorded when it comes, so `requests` has it while its answer waits.
    var delay: TimeInterval = 0
    /// What the answer waits for instead, when the test lets it go itself (`held(by:)`).
    var hold: StubHold?

    init(status: Int = 200, headers: [String: String] = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    /// The same answer, sent `seconds` after the request comes: for a screen's state while a request is
    /// out, such as the Log screen's "Estimating your meal…".
    func delayed(by seconds: TimeInterval) -> StubAnswer {
        var later = self
        later.delay = seconds
        return later
    }

    /// The same answer, sent only once the test calls `hold.release()`: for a test that does something
    /// while the request is out, which on a slow runner can outlast any delay.
    func held(by hold: StubHold) -> StubAnswer {
        var later = self
        later.hold = hold
        return later
    }

    /// JSON text, sent byte for byte.
    static func json(_ text: String, status: Int = 200) -> StubAnswer {
        StubAnswer(status: status, headers: ["Content-Type": "application/json; charset=utf-8"], body: Data(text.utf8))
    }

    static func text(_ text: String, status: Int) -> StubAnswer {
        StubAnswer(status: status, headers: ["Content-Type": "text/plain; charset=utf-8"], body: Data(text.utf8))
    }

    /// A fixture file of any name in a scenario folder, for an answer a test queues in code.
    static func fixture(_ file: String, scenario: String) throws -> StubAnswer {
        try FixtureFile.read(StubServer.fixturesFolder().appending(path: scenario).appending(path: file))
    }

    /// The answer as it goes on the wire.
    func encoded() -> Data {
        var head = "HTTP/1.1 \(status) Stub\r\n"
        for (name, value) in headers.sorted(by: { $0.key < $1.key }) {
            let lower = name.lowercased()
            if lower == "content-length" || lower == "connection" || lower == "transfer-encoding" { continue }
            head += "\(name): \(value)\r\n"
        }
        head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        return Data(head.utf8) + body
    }
}

/// Holds the answers given to it (`StubAnswer.held(by:)`) until the test releases them. Once released it
/// holds nothing: a request that comes later is answered at once.
final class StubHold: @unchecked Sendable {
    private let lock = NSLock()
    private var released = false
    private var waiting: [@Sendable () -> Void] = []

    /// Lets go of every answer held. Safe to call more than once.
    func release() {
        let ready = lock.withLock {
            released = true
            defer { waiting = [] }
            return waiting
        }
        for action in ready { action() }
    }

    /// Runs `action` once, when released, or now if it has been.
    func whenReleased(_ action: @escaping @Sendable () -> Void) {
        let now = lock.withLock {
            if !released { waiting.append(action) }
            return released
        }
        if now { action() }
    }
}

// MARK: - Fixture files

/// The fixture file for a request: "<METHOD> <target>.json", where the target is the path and query as
/// sent, without the leading "/". In the target, "/" is written "_" and "?" is written "@"; "_", "@" and
/// the characters Windows forbids in a name (\ : * " < > |, and control characters) are written as %XX.
/// So GET /api/meals/recent?q=egg is "GET api_meals_recent@q=egg.json".
enum FixtureName {
    static func of(method: String, target: String) -> String {
        var name = method.uppercased() + " "
        for scalar in target.drop(while: { $0 == "/" }).unicodeScalars {
            switch scalar {
            case "/":
                name += "_"
            case "?":
                name += "@"
            case "_", "@", "\\", ":", "*", "\"", "<", ">", "|":
                name += String(format: "%%%02X", scalar.value)
            default:
                if scalar.value < 0x20 || scalar.value == 0x7F {
                    name += String(format: "%%%02X", scalar.value)
                } else {
                    name.unicodeScalars.append(scalar)
                }
            }
        }
        return name + ".json"
    }
}

/// A fixture file: a JSON object with "status" (200 when absent), "headers" (an object of strings), and
/// "body" or "bodyFile". A body that is an object, an array, a number, true, false or null is sent exactly
/// as written in the file, with `Content-Type: application/json; charset=utf-8` unless "headers" gives
/// one. A body that is a string is sent as that text. "bodyFile" names a file in the same folder, sent as
/// its bytes (a photo, say). Any other key is refused, so a misspelt one is not silently ignored.
enum FixtureFile {
    static func read(_ url: URL) throws -> StubAnswer {
        let data = try Data(contentsOf: url)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw StubServerError("not a JSON object")
        }
        let unknown = Set(object.keys).subtracting(["status", "headers", "body", "bodyFile"])
        guard unknown.isEmpty else {
            throw StubServerError("unknown keys \(unknown.sorted()); a fixture has status, headers, and body or bodyFile")
        }
        var answer = StubAnswer()
        if let status = object["status"] {
            guard let number = status as? Int, (100...599).contains(number) else {
                throw StubServerError("status must be a number from 100 to 599")
            }
            answer.status = number
        }
        if let headers = object["headers"] {
            guard let strings = headers as? [String: String] else {
                throw StubServerError("headers must be an object of strings")
            }
            answer.headers = strings
        }
        let body = object["body"]
        let bodyFile = object["bodyFile"]
        if body != nil, bodyFile != nil {
            throw StubServerError("give body or bodyFile, not both")
        }
        if let bodyFile {
            guard let name = bodyFile as? String, !name.isEmpty, !name.contains("/") else {
                throw StubServerError("bodyFile must be the name of a file in the same folder")
            }
            answer.body = try Data(contentsOf: url.deletingLastPathComponent().appending(path: name))
        } else if let text = body as? String {
            answer.body = Data(text.utf8)
        } else if body != nil {
            guard let raw = RawJSON.member("body", of: data) else {
                throw StubServerError("the body could not be found in the file's text")
            }
            answer.body = raw
            if !answer.headers.keys.contains(where: { $0.lowercased() == "content-type" }) {
                answer.headers["Content-Type"] = "application/json; charset=utf-8"
            }
        }
        return answer
    }
}

/// The text of one member of a JSON object, exactly as written, so a fixture's body reaches the app byte
/// for byte: decoding and encoding it again could reorder its keys or write 160.2 as 160.19999999999999.
/// The input has already been read by JSONSerialization, so it is valid JSON.
enum RawJSON {
    static func member(_ key: String, of data: Data) -> Data? {
        let bytes = [UInt8](data)
        var i = bytes.starts(with: [0xEF, 0xBB, 0xBF]) ? 3 : 0
        let space: Set<UInt8> = [0x20, 0x09, 0x0A, 0x0D]

        func skipSpace() {
            while i < bytes.count, space.contains(bytes[i]) { i += 1 }
        }
        // From an opening quote to just past its closing quote.
        func skipString() -> Bool {
            i += 1
            while i < bytes.count {
                switch bytes[i] {
                case 0x5C: i += 2
                case 0x22: i += 1; return true
                default: i += 1
                }
            }
            return false
        }
        func skipValue() -> Bool {
            guard i < bytes.count else { return false }
            switch bytes[i] {
            case 0x22:
                return skipString()
            case 0x7B, 0x5B:
                var depth = 0
                while i < bytes.count {
                    switch bytes[i] {
                    case 0x22:
                        guard skipString() else { return false }
                        continue
                    case 0x7B, 0x5B:
                        depth += 1
                    case 0x7D, 0x5D:
                        depth -= 1
                        if depth == 0 {
                            i += 1
                            return true
                        }
                    default:
                        break
                    }
                    i += 1
                }
                return false
            default:
                while i < bytes.count, !space.contains(bytes[i]), ![0x2C, 0x7D, 0x5D].contains(bytes[i]) { i += 1 }
                return true
            }
        }

        skipSpace()
        guard i < bytes.count, bytes[i] == 0x7B else { return nil }
        i += 1
        while true {
            skipSpace()
            guard i < bytes.count, bytes[i] == 0x22 else { return nil }
            let keyStart = i
            guard skipString() else { return nil }
            let name = (try? JSONSerialization.jsonObject(with: Data(bytes[keyStart..<i]), options: .fragmentsAllowed)) as? String
            skipSpace()
            guard i < bytes.count, bytes[i] == 0x3A else { return nil }
            i += 1
            skipSpace()
            let valueStart = i
            guard skipValue() else { return nil }
            if name == key { return Data(bytes[valueStart..<i]) }
            skipSpace()
            guard i < bytes.count, bytes[i] == 0x2C else { return nil }
            i += 1
        }
    }
}

// MARK: - Reading a request

/// Reads one HTTP/1.1 request from the bytes received so far.
enum HTTPRequestParser {
    enum Outcome {
        /// More bytes are needed.
        case incomplete
        case complete(RecordedRequest)
        /// The request cannot be served: answer with this status and stop.
        case invalid(status: Int, problem: String)
    }

    static let maxHead = 64 << 10

    static func parse(_ buffer: Data, maxBody: Int = StubServer.maxBody) -> Outcome {
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else {
            return buffer.count > maxHead ? .invalid(status: 431, problem: "a request's head was over 64 KB") : .incomplete
        }
        var lines = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let requestLine = lines.removeFirst()
        let parts = requestLine.split(separator: " ", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[2].hasPrefix("HTTP/1."), !parts[0].isEmpty, parts[1].hasPrefix("/") else {
            return .invalid(status: 400, problem: "a request line could not be read: \(requestLine)")
        }
        var headers: [RecordedRequest.Header] = []
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else {
                return .invalid(status: 400, problem: "a header line could not be read: \(line)")
            }
            headers.append(.init(
                name: String(line[..<colon]),
                value: line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            ))
        }
        func value(_ name: String) -> String? {
            headers.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }?.value
        }
        if let encoding = value("Transfer-Encoding"), encoding.lowercased() != "identity" {
            return .invalid(status: 501, problem: "a request body was sent as Transfer-Encoding: \(encoding); the stand-in server reads Content-Length only")
        }
        var length = 0
        if let text = value("Content-Length") {
            guard let number = Int(text), number >= 0 else {
                return .invalid(status: 400, problem: "Content-Length is not a number: \(text)")
            }
            length = number
        }
        guard length <= maxBody else {
            return .invalid(status: 413, problem: "a request body of \(length) bytes is over the stand-in server's \(maxBody)")
        }
        let bodyStart = end.upperBound
        guard buffer.endIndex - bodyStart >= length else { return .incomplete }
        return .complete(RecordedRequest(
            method: String(parts[0]),
            target: String(parts[1]),
            headers: headers,
            body: Data(buffer[bodyStart..<bodyStart + length])
        ))
    }
}

// MARK: - One connection

/// One connection: read one request, send its answer, close. Used only on the server's queue.
private final class StubConnection: @unchecked Sendable {
    private let connection: NWConnection
    private weak var server: StubServer?
    private var buffer = Data()
    private var queue: DispatchQueue?

    init(connection: NWConnection, server: StubServer) {
        self.connection = connection
        self.server = server
    }

    func start(on queue: DispatchQueue) {
        self.queue = queue
        connection.stateUpdateHandler = { [self] state in
            switch state {
            case .failed, .cancelled: close()
            default: break
            }
        }
        connection.start(queue: queue)
        readRequest()
    }

    /// Closes the connection and lets go of it. Safe to call more than once.
    func close() {
        connection.stateUpdateHandler = nil
        connection.cancel()
        server?.forget(self)
    }

    private func readRequest() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [self] data, _, isComplete, error in
            if let data { buffer.append(data) }
            switch HTTPRequestParser.parse(buffer) {
            case .complete(let request):
                let answer = server?.respond(to: request) ?? .text("The stand-in server has stopped", status: 503)
                if let hold = answer.hold, let queue {
                    hold.whenReleased { queue.async { self.send(answer, to: request) } }
                } else if answer.delay > 0, let queue {
                    queue.asyncAfter(deadline: .now() + answer.delay) { [self] in send(answer, to: request) }
                } else {
                    send(answer, to: request)
                }
            case .invalid(let status, let problem):
                send(server?.fail(problem, status: status) ?? .text(problem, status: status))
            case .incomplete:
                if isComplete || error != nil {
                    close()
                } else {
                    readRequest()
                }
            }
        }
    }

    /// Sends the answer and closes the sending side, then waits for the app to close its side. An answer
    /// to a request read whole is recorded once it is sent (`StubServer.answered`).
    private func send(_ answer: StubAnswer, to request: RecordedRequest? = nil) {
        connection.send(content: answer.encoded(), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [self] error in
            if error != nil {
                close()
            } else {
                if let request { server?.didSend(answer, to: request) }
                drain()
            }
        })
    }

    private func drain() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { [self] _, _, isComplete, error in
            if isComplete || error != nil {
                close()
            } else {
                drain()
            }
        }
    }
}
