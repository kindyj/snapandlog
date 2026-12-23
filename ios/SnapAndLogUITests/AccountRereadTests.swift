import XCTest

/// The account changed while the app stays open (docs/ios.md, "The account is asked for again"): an address
/// confirmed in the browser, a plan ended on the website, a plan saved in Settings; and the locked AI's way
/// to Settings. On the real server's answers kept in Fixtures/log-answers, goal-answers and
/// today-plan-answers.
final class AccountRereadTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let needsWeight = "Log a weight to get your calculated goal. Until then this is your fixed goal."

    /// On the Log screen with the AI locked, the person opens the email's link in the browser and comes back:
    /// the AI is on, with no visit to Settings. Then words are typed, and away and back again: what is left
    /// is the server's, and the words are as typed.
    @MainActor
    func testTheAddressConfirmedInTheBrowserTurnsTheAIOn() throws {
        let log = "log-answers"
        let server = try startServer(log)
        let today = TodayTests.day(0)
        server.answer(
            "GET", "/api/me",
            try .fixture("me-needs-email.json", scenario: log), try .fixture("me-monthly.json", scenario: log),
            try .fixture("me-monthly-after.json", scenario: log)
        )
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: log))
        server.answer("GET", "/api/config", try .fixture("config.json", scenario: log))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let locked = app.staticTexts["The AI is not on for this account yet"]
        XCTAssertTrue(locked.waitForExistence(timeout: 10), "the AI is not locked to begin with")
        XCTAssertEqual(server.requests("GET", "/api/me").count, 1)

        awayAndBack(app)
        let on = app.buttons["Estimate with AI"].waitForExistence(timeout: 10)
        pause(1)
        snap("log-ai-on-after-confirming")
        XCTAssertTrue(on, "back from the browser, the AI is still not on")
        XCTAssertFalse(locked.exists)
        XCTAssertTrue(app.staticTexts["3 of 3 free AI uses left this month."].exists)

        let words = app.descendants(matching: .any)["log-words"].firstMatch
        words.tap()
        words.typeText("two eggs")
        XCTAssertTrue(waitFor { words.value as? String == "two eggs" }, "the words are \(String(describing: words.value))")
        awayAndBack(app)
        let fewer = app.staticTexts["2 of 3 free AI uses left this month."].waitForExistence(timeout: 10)
        XCTAssertTrue(fewer, "back again, the account was not asked for")
        XCTAssertEqual(words.value as? String, "two eggs", "coming back changed what was typed")
        XCTAssertEqual(server.requests("GET", "/api/me").count, 3, "not one request for the account for each return")
    }

    /// The plan ended on the website while Today was open: back in the app, the line about it goes at once,
    /// and the day is not shown until it was asked for with the account as it is now. Then a plan is on
    /// again, and a pull on Today brings the account with the day.
    @MainActor
    func testAPlanChangedOnTheWebsiteReachesTodayWithItsDay() throws {
        let goals = "goal-answers"
        let plans = "today-plan-answers"
        let server = try startServer(goals)
        let day = "/api/days/\(TodayTests.day(0))"
        server.answer("GET", "/api/me", try .fixture("me-kim.json", scenario: goals), try .fixture("plan-ended.json", scenario: goals))
        server.answer("GET", day, try .fixture("day-needs-weight.json", scenario: plans))
        let app = launchApp(server, token: token)
        let line = app.staticTexts["plan-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 30), "no line about the plan to begin with")
        XCTAssertEqual(line.label, needsWeight)

        let after = StubHold()
        server.answer("GET", day, try .fixture("day-after.json", scenario: goals).held(by: after))
        awayAndBack(app)
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "back in the app, the account was not asked for")
        let gone = line.waitForNonExistence(timeout: 10)
        let loading = app.staticTexts["Loading…"].waitForExistence(timeout: 5)
        snap("today-plan-ended-elsewhere-loading")
        XCTAssertTrue(gone, "with the plan ended, Today still asks for a weight: \(line.exists ? line.label : "")")
        XCTAssertTrue(loading, "the day of the plan before is still shown")
        after.release()
        let shown = app.staticTexts["1,800 left of 1,800"].waitForExistence(timeout: 10)
        snap("today-plan-ended-elsewhere")
        XCTAssertTrue(shown, "the day was not shown again")
        XCTAssertFalse(line.exists)

        server.answer("GET", "/api/me", try .fixture("me-kim.json", scenario: goals))
        server.answer("GET", day, try .fixture("day-on-pace.json", scenario: plans))
        let top = app.scrollViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
        top.press(forDuration: 0.1, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 400)))
        let onPace = "You burn about 2,291 a day at 178.2 lb; 446 under that loses 0.5% a week."
        let said = waitFor { line.exists && line.label == onPace }
        snap("today-plan-on-again")
        XCTAssertTrue(said, "after a pull: \(line.exists ? line.label : "no line")")
        XCTAssertEqual(server.requests("GET", "/api/me").count, 3)
    }

    /// The goal card's plan saved in Settings, its answer a plan by a date: Today does not show the day of
    /// the plan before beside the new one while the day is out, as the page forgets its day on a save.
    @MainActor
    func testAPlanSavedInSettingsHidesTheDayBeforeIt() throws {
        let goals = "goal-answers"
        let plans = "today-plan-answers"
        let server = try startServer(goals, "settings-answers")
        let day = "/api/days/\(TodayTests.day(0))"
        server.answer("GET", "/api/me", try .fixture("me-kim.json", scenario: goals))
        server.answer("GET", day, try .fixture("day-on-pace.json", scenario: plans))
        server.answer("PUT", "/api/plan", try .fixture("plan-by-date.json", scenario: goals))
        let app = launchApp(server, token: token)
        let line = app.staticTexts["plan-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 30), "no line about the plan to begin with")

        // Just after a launch the tab bar can be there and not yet laid out, and a tap on it is then lost.
        let settings = app.tabBars.buttons["Settings"]
        XCTAssertTrue(waitFor { settings.isHittable }, "the tab bar cannot be tapped")
        settings.tap()
        let save = app.buttons["Save goal"]
        reach(save, app)
        save.tap()
        XCTAssertTrue(waitFor { server.answered.contains { $0.method == "PUT" && $0.target == "/api/plan" } }, "the plan was not saved")
        XCTAssertTrue(waitFor { app.staticTexts["That works out to losing 0.5% of your weight a week."].exists }, "the card did not start again")

        let asked = server.requests("GET", day).count
        let after = StubHold()
        server.answer("GET", day, try .fixture("day-over-the-line.json", scenario: plans).held(by: after))
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(waitFor { server.requests("GET", day).count > asked }, "Today did not ask for its day")
        let loading = app.staticTexts["Loading…"].waitForExistence(timeout: 5)
        snap("today-loading-after-a-plan-saved")
        XCTAssertTrue(loading, "the day of the plan before is shown")
        XCTAssertFalse(line.exists, "the plan before is still explained: \(line.exists ? line.label : "")")
        after.release()
        XCTAssertTrue(waitFor { line.exists && line.label.hasPrefix("You burn about 2,296 a day") }, "the day with the new plan was not shown")
        XCTAssertEqual(server.requests("GET", "/api/me").count, 1, "the save's own answer is the account")
    }

    /// The AI is locked, on a server with Google on for the website and not for the app: the notice names the
    /// email address alone. Its "Go to Settings", on the label screen and on the Log screen, selects
    /// Settings, where the address is added; the screen it was pressed on is still under Today.
    @MainActor
    func testTheLockedNoticeLeadsToSettings() throws {
        let log = "log-answers"
        let server = try startServer(log, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-needs-email.json", scenario: log))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: log))
        // log-answers' config with the website's Google on (GOOGLE_CLIENT_ID) and the app's off.
        server.answer("GET", "/api/config", .json(
            #"{"google":true,"google_app":false,"apple":true,"mail":true,"signup":"open","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#
        ))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()

        let how = "It needs a confirmed email address first. In Settings, add your email address and open the link we send to it."
        let button = app.buttons["Go to Settings"]
        let offered = button.waitForExistence(timeout: 10)
        pause(1)
        snap("log-ai-locked-go-to-settings")
        XCTAssertTrue(offered, "the Log screen's notice has no Go to Settings")
        XCTAssertTrue(app.staticTexts[how].exists, "the notice names a way the app has not got")

        // The label screen's notice first.
        let label = app.buttons["Label: read a Nutrition Facts label from a photo"]
        reach(label, app)
        label.tap()
        XCTAssertTrue(app.navigationBars["Nutrition label"].waitForExistence(timeout: 10))
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the label screen's notice has no Go to Settings")
        XCTAssertTrue(app.staticTexts[how].exists)
        pause(1)
        snap("label-ai-locked-go-to-settings")
        goToSettings(button, app)

        // Today's tab again: the label screen as it was, and the Log screen under it.
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.navigationBars["Nutrition label"].waitForExistence(timeout: 10), "the label screen went")
        app.navigationBars["Nutrition label"].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 10))
        goToSettings(button, app)
        snap("settings-from-the-locked-notice")
    }

    /// The label screen as a sheet over the amount screen, for a product with no serving size: "Go to
    /// Settings" closes the sheet and then selects Settings. Today's tab again, the amount screen is there
    /// with the amount typed, and the sheet opens and closes as before.
    @MainActor
    func testGoToSettingsClosesTheLabelSheet() throws {
        let log = "log-answers"
        let server = try startServer(log, "settings-answers", "barcode-answers")
        server.answer("GET", "/api/me", try .fixture("me-needs-email.json", scenario: log))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        server.answer("GET", "/api/config", try .fixture("config.json", scenario: log))
        server.answer("POST", "/api/foods/barcode/0044000001247/serving-guess", try .fixture("guess-none.json", scenario: "product-answers"))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let barcode = app.buttons["Barcode: scan a packaged food"]
        reach(barcode, app)
        barcode.tap()
        let number = app.textFields["scan-typed"]
        XCTAssertTrue(number.waitForExistence(timeout: 10))
        number.tap()
        number.typeText("0044000001247")
        app.toolbars.buttons["Done"].tap()
        let lookUp = app.buttons["Look it up"]
        reach(lookUp, app)
        lookUp.tap()

        let amount = app.textFields["amount-field"]
        XCTAssertTrue(amount.waitForExistence(timeout: 10), "the product was not shown")
        amount.tap()
        amount.typeText("55")
        app.toolbars.buttons["Done"].tap()
        let photograph = app.buttons["Photograph the label"]
        reach(photograph, app)
        photograph.tap()
        let sheet = app.navigationBars["Nutrition label"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the label sheet did not open")
        let button = app.buttons["Go to Settings"]
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the sheet's notice has no Go to Settings")
        button.tap()
        let closed = sheet.waitForNonExistence(timeout: 10)
        snap("settings-from-the-label-sheet")
        XCTAssertTrue(closed, "the sheet stayed over Settings")
        settingsIsShown(app)

        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the amount screen went")
        XCTAssertFalse(sheet.exists, "the sheet came back")
        XCTAssertEqual(amount.value as? String, "55", "the amount typed was not kept")
        reach(photograph, app)
        photograph.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the sheet does not open again")
        app.buttons["label-sheet-back"].tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 10), "Back did not close the sheet")
        XCTAssertTrue(photograph.waitForExistence(timeout: 5), "Back from the sheet left the amount screen")
    }

    /// What the locked notice says needs GET /api/config. When that fails the notice says so, and "Try
    /// again" asks again; then it says how to turn the AI on, with its button.
    @MainActor
    func testTheLockedNoticeAsksAgainForWhatItCouldNotRead() throws {
        let log = "log-answers"
        let server = try startServer(log)
        server.answer("GET", "/api/me", try .fixture("me-needs-email.json", scenario: log))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        server.answer(
            "GET", "/api/config",
            .json(#"{"error":"Something went wrong on the server."}"#, status: 500), try .fixture("config.json", scenario: log)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let again = app.buttons["Try again"]
        let offered = again.waitForExistence(timeout: 10)
        snap("log-ai-locked-not-read")
        XCTAssertTrue(offered, "the notice does not offer to try again")
        XCTAssertTrue(app.staticTexts["Something went wrong on the server."].exists)
        XCTAssertFalse(app.buttons["Go to Settings"].exists)
        again.tap()
        XCTAssertTrue(app.buttons["Go to Settings"].waitForExistence(timeout: 10), "asked again, the notice has no Go to Settings")
        XCTAssertFalse(again.exists)
        XCTAssertEqual(server.requests("GET", "/api/config").count, 2)
    }

    // MARK: Helpers

    /// Presses "Go to Settings" and checks Settings is shown, with its email card and the tab bar.
    @MainActor
    private func goToSettings(_ button: XCUIElement, _ app: XCUIApplication) {
        reach(button, app)
        button.tap()
        settingsIsShown(app)
    }

    @MainActor
    private func settingsIsShown(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Signed in as Kim"].waitForExistence(timeout: 10), "Settings was not shown")
        XCTAssertTrue(app.textFields["email-address"].waitForExistence(timeout: 10), "Settings has no email address to add")
        XCTAssertTrue(app.tabBars.buttons["Today"].waitForExistence(timeout: 5), "Settings has no tab bar")
    }

    /// To the home screen and back, as to the browser.
    @MainActor
    private func awayAndBack(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    }
}
