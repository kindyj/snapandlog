import XCTest

/// "Before you go on" (issue #335) for an account that signs in only with Apple, which cannot sign in on
/// the website and so can agree only here, on the real server's answers kept in Fixtures/consent-answers
/// (the config in Fixtures/apple-answers, and Settings' AI estimates in Fixtures/settings-answers).
final class ConsentTests: ScreenshotTestCase {
    private let answers = "consent-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// The words could not be had, then could; the server's words and version with both boxes; Settings
    /// open past it with "Delete my account…"; each refusal in the server's words; a 409 whose wording
    /// could not be checked, said in the app's words; a new wording after a 409, shown with its box
    /// unticked; then agreed, and on to Today.
    @MainActor
    func testAnAppleAccountAgreesInTheAppAndGoesOnToToday() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        let busy = StubAnswer.json(#"{"error":"The server is busy. Try again in a few seconds."}"#, status: 503)
        server.answer("GET", "/api/me", try .fixture("me-needs-consent.json", scenario: answers))
        server.answer("GET", "/api/config", busy, try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer(
            "POST", "/api/me/consent",
            try .fixture("consent-no-adult.json", scenario: answers),
            try .fixture("consent-no-consent.json", scenario: answers),
            try .fixture("consent-old-wording.json", scenario: answers),
            try .fixture("consent-old-wording.json", scenario: answers),
            try .fixture("consent-agreed.json", scenario: answers)
        )
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, token: token)

        // The words to agree to could not be had: said, with a way to ask again, and nothing to agree to.
        let tryAgain = app.buttons["Try again"]
        let failed = tryAgain.waitForExistence(timeout: 30)
        pause(1)
        snap("consent-config-failed")
        XCTAssertTrue(failed, "a failed config offered no Try again")
        XCTAssertTrue(app.staticTexts["The server is busy. Try again in a few seconds."].exists)
        XCTAssertFalse(app.buttons["Agree and go on"].exists, "Agree was offered with no words to agree to")
        tryAgain.tap()

        // The server's words, both boxes unticked, and no longer a way to the website to agree.
        let consent = checkBox("consent-health", app)
        let shown = consent.waitForExistence(timeout: 10)
        pause(1)
        snap("consent-needed")
        XCTAssertTrue(shown, "the consent is not shown")
        XCTAssertTrue(app.staticTexts["Before you go on"].exists)
        XCTAssertTrue(consent.label.hasPrefix("I agree that Snap and Log collects and keeps my health data"), "the consent is not the server's words")
        XCTAssertTrue(consent.label.hasSuffix("or by emailing privacy@snapandlog.com."), "the consent's words are cut short")
        XCTAssertEqual(consent.value as? String, "Not ticked")
        XCTAssertEqual(checkBox("consent-adult", app).label, "I am 18 or older.")
        XCTAssertEqual(checkBox("consent-adult", app).value as? String, "Not ticked")
        XCTAssertFalse(app.buttons["Check again"].exists, "the screen still sends the person to the website")
        let ifNot = app.staticTexts["If you do not agree, Settings is where you can download everything the app holds about you, or delete your account."]
        reach(ifNot, app)
        snap("consent-needed-foot")

        // Settings stays open past it, with the way to delete this Apple account instead.
        let beforeSettings = server.answered.count
        app.tabBars.buttons["Settings"].tap()
        let delete = app.buttons["Delete my account…"]
        reach(delete, app)
        snap("consent-settings-delete")
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(consent.waitForExistence(timeout: 10), "back on Today, Before you go on is not shown")
        pause(1)
        // Settings asks for its AI estimates. Apple does not document whether a tab's state is kept while
        // another is shown: kept, the words are not asked for again; made anew, they are asked once more.
        // Nothing else is asked.
        let duringSettings = Array(sent(server).dropFirst(beforeSettings))
        XCTAssertTrue(
            duringSettings == ["GET /api/usage 200"] || duringSettings == ["GET /api/usage 200", "GET /api/config 200"],
            "the visit to Settings asked for \(duringSettings)"
        )

        // Neither box: the server's words for the first.
        agree(app)
        XCTAssertTrue(said("Tick the box to say you are 18 or older. Snap and Log is for adults only.", answer: 1, server, app))
        snap("consent-refused")
        let neither = body(server.requests("POST", "/api/me/consent").last)
        XCTAssertEqual(neither["adult"] as? Bool, false)
        XCTAssertEqual(neither["health_consent"] as? Bool, false)
        XCTAssertEqual(neither["consent_version"] as? String, "2026-12-06")

        tick("consent-adult", app)
        agree(app)
        XCTAssertTrue(said("Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it.", answer: 2, server, app))

        // A 409, and the words in force could not be had: a sentence true in the app, which says what to
        // do, in place of the server's, which says to reload the page. Both boxes stay ticked.
        server.answer("GET", "/api/config", busy)
        tick("consent-health", app)
        agree(app)
        XCTAssertTrue(said("The wording of the health data consent may have changed, and the app could not check it. Check your connection, then try again.", answer: 3, server, app))
        snap("consent-wording-not-checked")
        XCTAssertEqual(checkBox("consent-health", app).value as? String, "Ticked")
        XCTAssertEqual(checkBox("consent-adult", app).value as? String, "Ticked")

        // Tried again, the wording changed meanwhile: its new words, its box to tick again, and the app's
        // own sentence in place of the server's.
        server.answer("GET", "/api/config", try .newConsent())
        agree(app)
        XCTAssertTrue(said("The wording of the health data consent has changed since this screen opened. Read it again, and tick the box if you agree.", answer: 4, server, app))
        XCTAssertTrue(waitFor { self.checkBox("consent-health", app).label.hasPrefix("I agree to a new wording") }, "the new wording is not shown")
        snap("consent-new-wording")
        XCTAssertEqual(checkBox("consent-health", app).value as? String, "Not ticked", "the box was not unticked for the new wording")
        XCTAssertEqual(checkBox("consent-adult", app).value as? String, "Ticked")
        let both = body(server.requests("POST", "/api/me/consent").last)
        XCTAssertEqual(both["adult"] as? Bool, true)
        XCTAssertEqual(both["health_consent"] as? Bool, true)

        // Agreed: on to Today, which loads the day.
        tick("consent-health", app)
        agree(app)
        let agreed = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("consent-agreed-today")
        XCTAssertTrue(agreed, "agreeing did not go on to Today")
        let last = body(server.requests("POST", "/api/me/consent").last)
        XCTAssertEqual(last["adult"] as? Bool, true)
        XCTAssertEqual(last["health_consent"] as? Bool, true)
        XCTAssertEqual(last["consent_version"] as? String, "2026-12-09", "the new wording's version was not sent")

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/config 503", "GET /api/config 200"] + duringSettings + [
            "POST /api/me/consent 400", "POST /api/me/consent 400",
            "POST /api/me/consent 409", "GET /api/config 503",
            "POST /api/me/consent 409", "GET /api/config 200",
            "POST /api/me/consent 200",
            "GET /api/days/\(today) 200",
        ])
        let bearer = "Bearer \(token)"
        XCTAssertTrue(server.requests.allSatisfy { $0.header("Authorization") == bearer }, "a request went without the token")
    }

    // MARK: Helpers

    @MainActor
    private func checkBox(_ id: String, _ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    @MainActor
    private func tick(_ id: String, _ app: XCUIApplication) {
        let box = checkBox(id, app)
        reach(box, app)
        box.tap()
    }

    @MainActor
    private func agree(_ app: XCUIApplication) {
        let button = app.buttons["Agree and go on"]
        reach(button, app)
        button.tap()
    }

    /// Waits for the `answer`th answer to POST /api/me/consent, then for these words on the screen,
    /// matched by a predicate: a query by subscript refuses a string over 128 characters.
    @MainActor
    private func said(_ words: String, answer: Int, _ server: StubServer, _ app: XCUIApplication) -> Bool {
        let answered = waitFor {
            server.answered.filter { $0.method == "POST" && $0.target == "/api/me/consent" }.count == answer
        }
        XCTAssertTrue(answered, "the consent was not sent \(answer) times")
        return app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch.waitForExistence(timeout: 10)
    }
}
