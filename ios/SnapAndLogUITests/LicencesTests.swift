import XCTest

/// The app's "Acknowledgements and licences" (`LicencesView`), from Settings and from the sign-in screen:
/// the website's credits for the food databases and the GS1 list, and the licence of GS1's Barcode Syntax
/// Dictionary. The app carries the table derived from it, so Apache-2.0 section 4(a) asks that the licence
/// goes with it; its text is the file the website serves, added to the app by project.yml.
final class LicencesTests: ScreenshotTestCase {
    private let token = "a-made-up-token"

    /// Settings, the button, and the screen it opens: the credits, the copyright lines and the licence's
    /// text from its title to its last section, and Close back to Settings.
    @MainActor
    func testTheLicenceIsShownFromSettings() throws {
        try show(name: "licences")
    }

    /// Signed out, the same link under the legal links, on signing in and on making an account.
    @MainActor
    func testTheAcknowledgementsFromTheSignInScreen() throws {
        let server = try startServer("harness")
        let app = launchApp(server, token: "")

        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 30))
        let open = app.buttons["licences-button"]
        reach(open, app)
        snap("licences-sign-in")
        // The row above it, as the website's: signed out, Support is the way to reach anyone.
        let links = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Privacy policy")).firstMatch
        XCTAssertTrue(links.exists, "the legal links are not there")
        XCTAssertEqual(links.label, "Privacy policy · Consumer health data privacy policy · Terms of use · Support")
        open.tap()
        let title = app.staticTexts["Acknowledgements and licences"]
        XCTAssertTrue(app.staticTexts["licence-text"].waitForExistence(timeout: 10), "the screen did not open")
        XCTAssertTrue(title.exists)
        pause(1)
        snap("licences-signed-out")
        app.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 10), "Close did not come back to signing in")

        let create = app.buttons["Create a new account"]
        reach(create, app)
        create.tap()
        XCTAssertTrue(app.buttons["I already have an account"].waitForExistence(timeout: 10))
        reach(open, app)
    }

    @MainActor
    private func show(name: String) throws {
        let server = try startServer("today-answers", "today-signed-in", "settings-answers")
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, token: token)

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
        // The page's sections for what the app has, in its order; not the website's barcode reader.
        let parts = [
            "The app's code",
            "The code of the Snap and Log website and iPhone app is open source",
            "Food data",
            "Packaged-food numbers found by barcode may come from Open Food Facts",
            "Packaged-food numbers may also come from USDA FoodData Central",
            "Barcode standards data",
            "The list of GS1 Application Identifiers",
        ].map { app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", $0)).firstMatch }
        for part in parts {
            XCTAssertTrue(part.exists, "\(part) is not there")
        }
        if parts.allSatisfy(\.exists) {
            let tops = parts.map(\.frame.minY)
            XCTAssertEqual(tops, tops.sorted(), "the sections are out of the page's order")
        }
        XCTAssertFalse(app.staticTexts["Barcode reading software"].exists)

        // Close, at the top of the page.
        let close = app.buttons["Close"]
        XCTAssertTrue(close.isHittable, "Close is not reachable")
        close.tap()
        XCTAssertTrue(app.buttons["licences-button"].waitForExistence(timeout: 10), "Close did not come back to Settings")
    }
}
