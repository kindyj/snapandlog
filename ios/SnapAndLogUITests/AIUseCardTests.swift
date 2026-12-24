import XCTest

/// Settings' "AI estimates this month" (`AIUseCard`, C7 of #31), on the real server's answers kept in
/// Fixtures/settings-answers (printed on 2026-12-19; SettingsAnswers.swift in the core's tests has the same).
final class AIUseCardTests: ScreenshotTestCase {
    private let answers = "settings-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// An account holding a seat in the free AI program: the month's estimates and their cost, the seat's
    /// heading, what is left today, and until when the seat is kept, in the phone's time. Asked for again
    /// at each selection of Settings: a failure keeps the numbers before it and says why; the next answer
    /// replaces them, here with the line on estimates of a model with no known price.
    @MainActor
    func testASeatHolderSeesTheMonthAndWhatIsLeft() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-ari.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/usage",
            try .fixture("usage-three.json", scenario: answers),
            // The words of the server's handler for an error it did not expect (server/app.js).
            .json(#"{"error":"Something went wrong on the server."}"#, status: 500),
            try .fixture("usage-unpriced.json", scenario: answers)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        let estimates = app.staticTexts["ai-use-estimates"]
        reach(estimates, app)
        let note = app.staticTexts["ai-use-note"]
        reach(note, app)
        showTheCardsTitle(app)
        snap("settings-ai-use-seat", after: 1)
        XCTAssertTrue(app.staticTexts["AI estimates this month"].exists)
        XCTAssertEqual(estimates.label, "3 estimates, about $0.05 ($0.018 each on average)")
        XCTAssertTrue(app.staticTexts["AI uses today"].exists, "the seat's heading is not shown")
        XCTAssertEqual(app.staticTexts["ai-use-allowance"].label, "7 of 10 AI uses left today.")
        // The note's {date} is its time in the phone's own, as the app writes it (`localWhen`).
        let at = try XCTUnwrap(try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse("2027-01-18T20:46:30.000Z"))
        let when = at.formatted(.dateTime.month(.wide).day().hour().minute())
        XCTAssertEqual(note.label, "You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by \(when) to keep it.")

        // Selected again: the ask fails, the month's numbers stay, and why is said.
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10))
        app.tabBars.buttons["Settings"].tap()
        let busy = app.staticTexts["Something went wrong on the server."]
        let failed = busy.waitForExistence(timeout: 10)
        reach(busy, app)
        snap("settings-ai-use-failed")
        XCTAssertTrue(failed, "the failure was not said")
        XCTAssertEqual(estimates.label, "3 estimates, about $0.05 ($0.018 each on average)", "the numbers before the failure went")

        // Again: the new answer, with estimates of a model with no known price, and the failure no longer said.
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10))
        app.tabBars.buttons["Settings"].tap()
        let fresh = waitFor { estimates.exists && estimates.label == "4 estimates, about $0.05 ($0.013 each on average)" }
        let unpriced = app.staticTexts["1 of them used a model with no known price and are not in the total."]
        reach(unpriced, app)
        showTheCardsTitle(app)
        snap("settings-ai-use-unpriced")
        XCTAssertTrue(fresh, "the new answer is not shown: \(estimates.label)")
        XCTAssertFalse(busy.exists, "the failure is still said")

        let asked = sent(server)
        XCTAssertEqual(Array(asked.prefix(3)), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200"])
        XCTAssertEqual(asked.filter { $0.hasPrefix("GET /api/usage") }, ["GET /api/usage 200", "GET /api/usage 500", "GET /api/usage 200"])
        XCTAssertTrue(
            Set(asked.dropFirst(3)).isSubset(of: ["GET /api/days/\(today) 200", "GET /api/usage 500", "GET /api/usage 200"]),
            "something else was sent: \(asked)"
        )
        XCTAssertTrue(server.requests("GET", "/api/usage").allSatisfy { $0.header("Authorization") == "Bearer \(token)" })
    }

    // MARK: Helpers

    /// Drags the page down a little at a time, slowly, until the card's title is clear of the strip over the
    /// clock, so a picture shows the whole card: `reach` can leave its first lines under the strip. Only for
    /// pictures, so only in a run that asked for them.
    @MainActor
    private func showTheCardsTitle(_ app: XCUIApplication) {
        guard Self.picturesAsked else { return }
        let title = app.staticTexts["AI estimates this month"]
        for _ in 0..<4 {
            if title.frame.minY >= 70 { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).press(
                forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
                withVelocity: .slow, thenHoldForDuration: 0.2
            )
        }
    }
}
