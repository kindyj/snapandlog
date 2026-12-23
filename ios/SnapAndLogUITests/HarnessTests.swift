import os
import XCTest

/// The stand-in server and ScreenshotTestCase (docs/ios.md, "Writing a UI test with canned answers"),
/// tested without the app, in milliseconds. TodayTests runs the whole way: the app asks the stand-in
/// server and shows its answers.
final class HarnessTests: ScreenshotTestCase {
    func testFixtureNames() {
        let cases: [(method: String, target: String, name: String)] = [
            ("GET", "/api/config", "GET api_config.json"),
            ("put", "/api/weights/2026-12-08", "PUT api_weights_2026-12-08.json"),
            ("POST", "/api/foods/barcode/0123/serving-guess", "POST api_foods_barcode_0123_serving-guess.json"),
            ("GET", "/api/meals/recent?q=egg", "GET api_meals_recent@q=egg.json"),
            ("GET", "/api/meals/recent?q=egg%20white&limit=5", "GET api_meals_recent@q=egg%20white&limit=5.json"),
            ("GET", "/api/meals/12/thumb?v=a_b@c", "GET api_meals_12_thumb@v=a%5Fb%40c.json"),
            ("GET", "/api/x?a=1:2*3|4", "GET api_x@a=1%3A2%2A3%7C4.json"),
        ]
        for row in cases {
            XCTAssertEqual(FixtureName.of(method: row.method, target: row.target), row.name, "\(row.method) \(row.target)")
        }
    }

    func testRequestIsReadOnceItsWholeBodyHasCome() {
        let body = Data(repeating: 0x61, count: 8 << 20)
        let head = Data("POST /api/analyze HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-length: \(body.count)\r\n\r\n".utf8)

        guard case .incomplete = HTTPRequestParser.parse(Data("GET /api/me HTTP/1.1\r\nHo".utf8)) else {
            return XCTFail("Read a request before its head had all come")
        }
        guard case .incomplete = HTTPRequestParser.parse(head + body.prefix(1000)) else {
            return XCTFail("Read a request before its body had all come")
        }
        guard case .complete(let request) = HTTPRequestParser.parse(head + body) else {
            return XCTFail("Did not read a whole 8 MB request")
        }
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.target, "/api/analyze")
        XCTAssertEqual(request.header("Content-Length"), "\(body.count)")
        XCTAssertEqual(request.body, body)
    }

    func testRequestsItCannotServeAreRefused() {
        let chunked = Data("POST /api/meals HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n".utf8)
        guard case .invalid(let status, _) = HTTPRequestParser.parse(chunked) else {
            return XCTFail("Took a chunked body")
        }
        XCTAssertEqual(status, 501)

        let tooBig = Data("POST /api/meals HTTP/1.1\r\nContent-Length: \(StubServer.maxBody + 1)\r\n\r\n".utf8)
        guard case .invalid(let bigStatus, _) = HTTPRequestParser.parse(tooBig) else {
            return XCTFail("Waited for a body over the limit")
        }
        XCTAssertEqual(bigStatus, 413)
    }

    func testAnswersSetInCodeComeInTurnThenTheLastRepeats() throws {
        let server = try StubServer(scenarios: ["harness"])
        server.answer("GET", "/api/me", .text("busy", status: 503), .json(#"{"user":null}"#))

        XCTAssertEqual(server.respond(to: request("GET", "/api/me")).status, 503)
        XCTAssertEqual(server.respond(to: request("GET", "/api/me")).status, 200)
        XCTAssertEqual(server.respond(to: request("GET", "/api/me")).status, 200)
        // Set for the path alone, it answers the path with any query too.
        XCTAssertEqual(server.respond(to: request("GET", "/api/me?again=1")).status, 200)

        // The fixture answers a query it does not name, and an answer set in code comes before it.
        XCTAssertTrue(text(server.respond(to: request("GET", "/api/config?again=1"))).contains(#""signup":"invite""#))
        server.answer("GET", "/api/config", .json(#"{"signup":"open"}"#))
        XCTAssertEqual(text(server.respond(to: request("GET", "/api/config"))), #"{"signup":"open"}"#)

        XCTAssertEqual(server.requests.map(\.target), ["/api/me", "/api/me", "/api/me", "/api/me?again=1", "/api/config?again=1", "/api/config"])
        XCTAssertEqual(server.failures, [])
    }

    func testAHeldAnswerWaitsForItsRelease() {
        let hold = StubHold()
        let sent = OSAllocatedUnfairLock(initialState: [String]())
        hold.whenReleased { sent.withLock { $0.append("first") } }
        hold.whenReleased { sent.withLock { $0.append("second") } }
        XCTAssertEqual(sent.withLock { $0 }, [])

        hold.release()
        XCTAssertEqual(sent.withLock { $0 }, ["first", "second"])

        // Released, it holds nothing more, and a second release sends nothing again.
        hold.whenReleased { sent.withLock { $0.append("later") } }
        hold.release()
        XCTAssertEqual(sent.withLock { $0 }, ["first", "second", "later"])
    }

    func testRequestWithNoAnswerIsA500NamingTheFile() throws {
        let server = try StubServer(scenarios: ["harness"])
        let answer = server.respond(to: request("POST", "/api/meals"))

        XCTAssertEqual(answer.status, 500)
        XCTAssertTrue(text(answer).contains(#""POST api_meals.json""#), text(answer))
        XCTAssertEqual(server.failures.count, 1)
    }

    func testFixtureBodyIsSentAsWritten() throws {
        let answer = try StubAnswer.fixture("GET api_config.json", scenario: "harness")
        XCTAssertEqual(answer.status, 200)
        XCTAssertEqual(answer.headers["Cache-Control"], "no-store")
        XCTAssertEqual(answer.headers["Content-Type"], "application/json; charset=utf-8")
        XCTAssertTrue(text(answer).hasPrefix(#"{"google":false,"google_app":false,"apple":false,"mail":true,"signup":"invite","consent":{"#), text(answer))

        let file = #"{ "status" : 201, "body" : {"weight": 160.2, "note": "a } and a \" and a ]", "list": [1, {"x": []}]} , "z": 1}"#
        let body = RawJSON.member("body", of: Data(file.utf8)).map { String(decoding: $0, as: UTF8.self) }
        XCTAssertEqual(body, #"{"weight": 160.2, "note": "a } and a \" and a ]", "list": [1, {"x": []}]}"#)
        let status = RawJSON.member("status", of: Data(file.utf8)).map { String(decoding: $0, as: UTF8.self) }
        XCTAssertEqual(status, "201")
    }

    private func request(_ method: String, _ target: String) -> RecordedRequest {
        RecordedRequest(method: method, target: target, headers: [], body: Data())
    }

    private func text(_ answer: StubAnswer) -> String {
        String(decoding: answer.body, as: UTF8.self)
    }
}
