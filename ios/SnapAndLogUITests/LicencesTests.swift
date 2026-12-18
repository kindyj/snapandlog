import XCTest

/// The licence of GS1's Barcode Syntax Dictionary, shown from Settings (`LicencesView`): the app carries
/// the table derived from it, so Apache-2.0 section 4(a) asks that the licence goes with it. The text is
/// the file the website serves, added to the app by project.yml.
final class LicencesTests: ScreenshotTestCase {
    private let token = "a-made-up-token"

    /// Settings, the button, and the screen it opens: the copyright lines and the licence's text from its
    /// title to its last section, and Close back to Settings. Kept at the default text size and at one
    /// accessibility size.
    @MainActor
    func testTheLicenceIsShownFromSettings() throws {
        try show(name: "licences", arguments: [])
    }

    @MainActor
    func testTheLicenceInLargerText() throws {
        try show(
            name: "licences-larger-text",
            arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        )
    }

    @MainActor
    private func show(name: String, arguments: [String]) throws {
        let server = try startServer("today-answers", "today-signed-in")
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, token: token, arguments: arguments)

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let open = app.buttons["licences-button"]
        reach(open, app)
        snap("\(name)-settings")
        open.tap()

        let text = app.staticTexts["licence-text"]
        let shown = text.waitForExistence(timeout: 10)
        pause(1)
        snap(name)
        XCTAssertTrue(shown, "the licence screen did not open")
        let label = text.label
        for part in [
            "GS1 Barcode Syntax Dictionary",
            "Copyright (c) 2021-2026 GS1 AISBL",
            "Apache License",
            "4. Redistribution.",
            "END OF TERMS AND CONDITIONS",
        ] {
            XCTAssertTrue(label.contains(part), "the licence text lacks \"\(part)\"")
        }
        XCTAssertFalse(label.contains("missing from this build"), "the text was not in the app")
        XCTAssertTrue(app.staticTexts["Acknowledgements and licences"].exists)

        // The page's end, and Close.
        let close = app.buttons["Close"]
        for _ in 0..<15 where !close.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(close.isHittable, "Close could not be scrolled to")
        snap("\(name)-end")
        close.tap()
        XCTAssertTrue(app.buttons["licences-button"].waitForExistence(timeout: 10), "Close did not come back to Settings")
    }
}
