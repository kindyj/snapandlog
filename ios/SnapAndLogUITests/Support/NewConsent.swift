import XCTest

extension StubAnswer {
    /// An account's answer (GET /api/me) with `needs_consent` true, as after the server's wording changed.
    func needingConsent() throws -> StubAnswer {
        var answer = self
        let text = String(decoding: body, as: UTF8.self)
        let asked = text.replacingOccurrences(of: #""needs_consent":false"#, with: #""needs_consent":true"#)
        XCTAssertNotEqual(asked, text, "the answer has no needs_consent to turn")
        answer.body = Data(asked.utf8)
        return answer
    }

    /// GET /api/config with a consent of new words and a new version, "2026-12-09", as after the server's
    /// wording changed: a config fixture, Fixtures/apple-answers/config-apple.json unless another is
    /// named, with its consent replaced. Made up: the server has had one wording so far.
    static func newConsent(_ file: String = "config-apple.json", scenario: String = "apple-answers") throws -> StubAnswer {
        var answer = try StubAnswer.fixture(file, scenario: scenario)
        let text = String(decoding: answer.body, as: UTF8.self)
        let consent = try XCTUnwrap(text.range(of: #""consent":\{.*\}\}"#, options: .regularExpression))
        answer.body = Data(text.replacingCharacters(
            in: consent, with: #""consent":{"version":"2026-12-09","text":"I agree to a new wording, made up for this test."}}"#
        ).utf8)
        return answer
    }
}
