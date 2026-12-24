import XCTest

/// Settings' "Signed in somewhere else?" (`SignOutEverywhereCard`, A10 of #31), on the real server's
/// answers kept in Fixtures/settings-answers (printed on 2026-12-19; SettingsAnswers.swift in the core's
/// tests has the same), with the config from Fixtures/apple-answers.
final class SignOutEverywhereTests: ScreenshotTestCase {
    private let answers = "settings-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// The card under Sign out. Without the server's yes, the phone stays signed in and the card says
    /// why; with it, the sign-in screen, and the token no longer sent.
    @MainActor
    func testEverySessionEndsOnlyOnceTheServerSaysSo() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/config", try .fixture("config-open.json", scenario: "apple-answers"))
        server.answer(
            "POST", "/api/logout/all",
            // The words of the server's handler for an error it did not expect (server/app.js).
            .json(#"{"error":"Something went wrong on the server."}"#, status: 500),
            try .fixture("logout-all.json", scenario: answers)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        let everywhere = app.buttons["Sign out everywhere"]
        reach(everywhere, app)
        snap("settings-sign-out-everywhere", after: 1)
        XCTAssertTrue(app.staticTexts["Signed in somewhere else?"].exists)
        XCTAssertTrue(
            app.staticTexts["Signs this account out of every phone and browser, this one too. For a lost phone, or a sign-in left on someone else's computer."].exists,
            "the note is not the page's"
        )
        XCTAssertLessThan(app.buttons["Sign out"].frame.minY, everywhere.frame.minY, "the card is not under Sign out")

        // No yes from the server: still signed in, and why is said.
        everywhere.tap()
        let failure = app.staticTexts["Something went wrong on the server."]
        let said = failure.waitForExistence(timeout: 15)
        reach(failure, app)
        snap("settings-sign-out-everywhere-failed")
        XCTAssertTrue(said, "the failure was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "signed out without the server's yes")

        // The server's yes: the sign-in screen.
        reach(everywhere, app)
        everywhere.tap()
        let signIn = app.buttons["Sign in"].waitForExistence(timeout: 15)
        snap("sign-out-everywhere-done", after: 1)
        XCTAssertTrue(signIn, "the sign-in screen did not show")
        XCTAssertTrue(waitFor { !app.tabBars.firstMatch.exists }, "still signed in")
        XCTAssertNotNil(server.waitForRequest("GET", "/api/config"), "the sign-in screen did not ask for the config")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/logout/all 500", "POST /api/logout/all 200",
            "GET /api/config 200",
        ])
        for request in server.requests("POST", "/api/logout/all") {
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
        XCTAssertNil(server.requests("GET", "/api/config").first?.header("Authorization"), "the token was kept after every session ended")
    }
}
