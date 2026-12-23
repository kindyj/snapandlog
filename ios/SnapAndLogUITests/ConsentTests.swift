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
        snap("consent-config-failed", after: 1)
        XCTAssertTrue(failed, "a failed config offered no Try again")
        XCTAssertTrue(app.staticTexts["The server is busy. Try again in a few seconds."].exists)
        XCTAssertFalse(app.buttons["Agree and go on"].exists, "Agree was offered with no words to agree to")
        tryAgain.tap()

        // The server's words, both boxes unticked, and no longer a way to the website to agree.
        let consent = checkBox("consent-health", app)
        let shown = consent.waitForExistence(timeout: 10)
        snap("consent-needed", after: 1)
        XCTAssertTrue(shown, "the consent is not shown")
        XCTAssertTrue(app.staticTexts["Before you go on"].exists)
        XCTAssertTrue(consent.label.hasPrefix("I agree that Snap and Log collects and keeps my health data"), "the consent is not the server's words")
        XCTAssertTrue(consent.label.hasSuffix("or by emailing privacy@snapandlog.com."), "the consent's words are cut short")
        XCTAssertEqual(consent.value as? String, "Not ticked")
        XCTAssertEqual(checkBox("consent-adult", app).label, "I am 18 or older.")
        XCTAssertEqual(checkBox("consent-adult", app).value as? String, "Not ticked")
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
        XCTAssertEqual(neither["consent_version"] as? String, "2026-12-22")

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

    /// The consent is asked for again in the middle of a meal, when the account is read after an AI use:
    /// it stands in front of the editor, Settings can be visited from it, and once the person agrees the
    /// editor is there with the new estimate, the words, the weight, the part of the day and the photo, and saves.
    @MainActor
    func testAgreeingGivesBackTheEstimateBeingChecked() throws {
        let log = "log-answers"
        let server = try startServer(log, "settings-answers")
        let today = TodayTests.day(0)
        let after = try StubAnswer.fixture("me-monthly-after.json", scenario: log)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log), after, try after.needingConsent())
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", after)
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-empty.json", scenario: log), try .fixture("day-after-log.json", scenario: log)
        )
        server.answer(
            "POST", "/api/analyze",
            try .fixture("estimate-photo.json", scenario: log), try .fixture("estimate-again.json", scenario: log)
        )
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: log))
        let app = launchApp(server, token: token, environment: ["SNAPLOG_TEST_PHOTO": "1"], arguments: ["-weightUnit", "g"])

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let pick = app.buttons["photo-pick"]
        XCTAssertTrue(pick.waitForExistence(timeout: 10))
        pick.tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        let estimate = app.buttons["Estimate with AI"]
        reach(estimate, app)
        XCTAssertTrue(waitFor { estimate.isEnabled })
        estimate.tap()
        let editor = app.navigationBars["Check the estimate"]
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "the estimate did not open in the editor")
        app.buttons["Lunch"].tap()
        let weight = app.textFields["meal-weight"]
        reach(weight, app)
        weight.tap()
        XCTAssertTrue(waitForFocus(weight, timeout: 30))
        typeAndWait("340", into: weight)
        app.toolbars.buttons["Done"].tap()
        let ask = app.buttons["Ask the AI again"]
        reach(ask, app)
        ask.tap()

        // In front of the editor: nothing of the meal can be reached.
        let consent = checkBox("consent-health", app)
        XCTAssertTrue(consent.waitForExistence(timeout: 20), "the consent is not asked for")
        snap("consent-over-the-editor", after: 1)
        // Not `exists`: XCUITest lists what is hidden too.
        XCTAssertTrue(waitFor { !app.buttons["Save meal"].isHittable }, "the meal can be saved behind the consent")
        XCTAssertTrue(waitFor { !app.textFields["meal-weight"].isHittable }, "the editor can be reached behind the consent")

        // To Settings and back.
        let settings = app.buttons["Go to Settings"]
        reach(settings, app)
        settings.tap()
        XCTAssertTrue(app.tabBars.buttons["Settings"].waitForExistence(timeout: 10))
        reach(app.buttons["Delete my account…"], app)
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(consent.waitForExistence(timeout: 10), "back on Today, Before you go on is not shown")

        tick("consent-adult", app)
        tick("consent-health", app)
        agree(app)
        let back = editor.waitForExistence(timeout: 15)
        snap("consent-agreed-editor", after: 1)
        XCTAssertTrue(back, "agreeing did not give the editor back")
        XCTAssertTrue(waitFor { !consent.exists }, "the consent stayed over the editor")
        XCTAssertTrue(app.images["meal-photo"].exists, "the photo was not kept")
        let title = app.textFields["meal-title"]
        XCTAssertEqual(title.value as? String, "Grilled trout, rice and green beans", "the estimate was not kept")
        XCTAssertEqual(weight.value as? String, "340", "the weight was not kept")
        XCTAssertTrue(app.buttons["Lunch"].isSelected, "the part of the day was not kept")

        let save = app.buttons["Save meal"]
        reach(save, app)
        save.tap()
        XCTAssertTrue(app.buttons["meal-1"].waitForExistence(timeout: 10), "Today does not show the new meal")
        let meal = body(server.requests("POST", "/api/meals").first)
        XCTAssertEqual(meal["title"] as? String, "Grilled trout, rice and green beans")
        XCTAssertEqual(meal["slot"] as? String, "lunch")
        XCTAssertNotNil(meal["thumb"] as? String, "the photo was not saved")
        XCTAssertEqual(server.requests("POST", "/api/analyze").count, 2, "the AI was asked again")
    }

    /// The same in the label sheet, which covers the tabs: the consent is asked for in the sheet, closing it
    /// is offered, and once the person agrees the label that was read is there to check.
    @MainActor
    func testAgreeingGivesBackTheLabelInItsSheet() throws {
        let log = "log-answers"
        let server = try startServer("label-answers", "product-answers", "barcode-answers")
        let after = try StubAnswer.fixture("me-monthly-after.json", scenario: log)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log), try after.needingConsent())
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", after)
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        let code = "0044000001247"
        server.answer("POST", "/api/foods/barcode/\(code)/serving-guess", try .fixture("guess-none.json", scenario: "product-answers"))
        server.answer("POST", "/api/foods/label", try .fixture("label-oats.json", scenario: "label-answers"))
        let scan = #"[[["ean13","\#(code)"]]]"#
        let app = launchApp(server, token: token, environment: ["SNAPLOG_TEST_PHOTO": "1", "SNAPLOG_TEST_SCAN": scan])

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let barcode = app.buttons["Barcode: scan a packaged food"]
        reach(barcode, app)
        barcode.tap()
        let photograph = app.buttons["Photograph the label"]
        XCTAssertTrue(photograph.waitForExistence(timeout: 15), "the product was not shown")
        reach(photograph, app)
        photograph.tap()
        let pick = app.buttons["label-pick-label"]
        XCTAssertTrue(pick.waitForExistence(timeout: 10))
        for _ in 0..<5 {
            if pick.isHittable { break }
            app.swipeUp()
        }
        pick.tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        let read = app.buttons["Read the label with AI"]
        XCTAssertTrue(app.images["label-photo-label"].waitForExistence(timeout: 10))
        for _ in 0..<5 {
            if read.isHittable { break }
            app.swipeUp()
        }
        read.tap()

        // The one in front: the screens under the sheet ask too.
        let close = app.buttons["Close without saving"]
        XCTAssertTrue(close.waitForExistence(timeout: 20), "the consent is not asked for in the sheet")
        snap("consent-over-the-label", after: 1)
        XCTAssertTrue(waitFor { !app.buttons["Save this product"].isHittable }, "the label can be saved behind the consent")
        for id in ["consent-adult", "consent-health"] { inFront(id, app).tap() }
        XCTAssertEqual(inFront("consent-health", app).value as? String, "Ticked", "the boxes cannot be ticked in the sheet")
        let agrees = app.buttons.matching(NSPredicate(format: "label == %@", "Agree and go on"))
        func agree() -> XCUIElement? { agrees.allElementsBoundByIndex.first { $0.isHittable } }
        for _ in 0..<5 {
            if agree() != nil { break }
            app.swipeUp()
        }
        try XCTUnwrap(agree(), "Agree cannot be tapped in the sheet").tap()
        let back = app.navigationBars["Check the label"].waitForExistence(timeout: 15)
        snap("consent-agreed-label", after: 1)
        XCTAssertTrue(back, "agreeing did not give the label back")
        XCTAssertEqual(app.textFields["label-name"].value as? String, "Rolled Oats")
        XCTAssertEqual(server.requests("POST", "/api/foods/label").count, 1, "the AI was asked again")
    }

    /// Weight, asked behind the consent and left for Settings, is asked for again once the person agrees: a
    /// goal changed in Settings meanwhile changes its road.
    @MainActor
    func testWeightIsAskedForAgainOnAgreeing() throws {
        let log = "log-answers"
        let server = try startServer(log, "settings-answers")
        let after = try StubAnswer.fixture("me-monthly-after.json", scenario: log)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log), try after.needingConsent())
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", after)
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        server.answer("GET", "/api/weights", try .fixture("weights-none.json", scenario: "weight-answers"))
        server.answer("POST", "/api/analyze", try .fixture("estimate-photo.json", scenario: log))
        let app = launchApp(server, token: token, environment: ["SNAPLOG_TEST_PHOTO": "1"])

        // Weight open once, so it is there behind the consent.
        let tabs = app.tabBars
        XCTAssertTrue(tabs.buttons["Weight"].waitForExistence(timeout: 30))
        tabs.buttons["Weight"].tap()
        XCTAssertTrue(waitFor { self.weightAnswers(server) == 1 })
        tabs.buttons["Today"].tap()
        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10))
        app.buttons["photo-pick"].tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        let estimate = app.buttons["Estimate with AI"]
        reach(estimate, app)
        XCTAssertTrue(waitFor { estimate.isEnabled })
        estimate.tap()
        let settings = app.buttons["Go to Settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 20), "the consent is not asked for")
        reach(settings, app)
        settings.tap()

        XCTAssertTrue(tabs.buttons["Weight"].waitForExistence(timeout: 10))
        tabs.buttons["Weight"].tap()
        XCTAssertTrue(waitFor { self.weightAnswers(server) == 2 }, "selecting Weight did not ask for it")
        tabs.buttons["Settings"].tap()
        XCTAssertTrue(app.buttons["Delete my account…"].waitForExistence(timeout: 10))
        tabs.buttons["Weight"].tap()
        for id in ["consent-adult", "consent-health"] { inFront(id, app).tap() }
        agree(app)
        XCTAssertTrue(waitFor { self.weightAnswers(server) == 3 }, "agreeing did not ask for Weight again")
        XCTAssertTrue(app.staticTexts["Weight"].waitForExistence(timeout: 10))
    }

    /// The consent's wording changed while the app was away, with an estimate not saved yet: back in the app
    /// it stands in front of the editor, and once the person agrees the meal is there, and saves.
    @MainActor
    func testAReturnThatFindsANewConsentKeepsTheUnsavedMeal() throws {
        let log = "log-answers"
        let server = try startServer(log)
        let after = try StubAnswer.fixture("me-monthly-after.json", scenario: log)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log), after, try after.needingConsent())
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", after)
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        server.answer("POST", "/api/analyze", try .fixture("estimate-photo.json", scenario: log))
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: log))
        let app = launchApp(server, token: token, environment: ["SNAPLOG_TEST_PHOTO": "1"])

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10))
        app.buttons["photo-pick"].tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        let estimate = app.buttons["Estimate with AI"]
        reach(estimate, app)
        XCTAssertTrue(waitFor { estimate.isEnabled })
        estimate.tap()
        let editor = app.navigationBars["Check the estimate"]
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "the estimate did not open in the editor")
        app.buttons["Lunch"].tap()
        let title = app.textFields["meal-title"]
        reach(title, app)
        let estimated = try XCTUnwrap(title.value as? String)
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        replaceText(in: title, deleting: estimated.utf16.count, with: "Sunday lunch")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "the account was not asked for after the AI use")
        XCTAssertFalse(checkBox("consent-health", app).exists)

        awayAndBack(app)
        let asked = checkBox("consent-health", app).waitForExistence(timeout: 15)
        snap("consent-on-return-over-the-editor", after: 1)
        XCTAssertTrue(asked, "back in the app, the new consent is not asked for")
        XCTAssertTrue(waitFor { !app.buttons["Save meal"].isHittable }, "the meal can be saved behind the consent")
        XCTAssertTrue(waitFor { !title.isHittable }, "the editor can be reached behind the consent")
        XCTAssertTrue(waitFor { !app.keyboards.firstMatch.exists }, "the keyboard stayed up")

        tick("consent-adult", app)
        tick("consent-health", app)
        agree(app)
        XCTAssertTrue(waitFor { editor.exists && title.isHittable }, "agreeing did not give the editor back")
        XCTAssertEqual(title.value as? String, "Sunday lunch", "the name typed was not kept")
        XCTAssertTrue(app.buttons["Lunch"].isSelected, "the part of the day was not kept")
        let save = app.buttons["Save meal"]
        reach(save, app)
        save.tap()
        XCTAssertTrue(waitFor { !server.requests("POST", "/api/meals").isEmpty }, "the meal was not sent")
        let meal = body(server.requests("POST", "/api/meals").first)
        XCTAssertEqual(meal["title"] as? String, "Sunday lunch")
        XCTAssertEqual(meal["slot"] as? String, "lunch")
        XCTAssertNotNil(meal["thumb"] as? String, "the photo was not saved")
        XCTAssertEqual(server.requests("POST", "/api/analyze").count, 1, "the AI was asked again")
    }

    /// "Delete this meal?" is open when the new consent is found. The question belongs to the system and
    /// stays in front of the consent; put away, it has deleted nothing, the consent can be agreed to, and
    /// the meal is there as it was.
    @MainActor
    func testAReturnThatFindsANewConsentUnderAQuestion() throws {
        let log = "log-answers"
        let server = try startServer("today-answers", "today-signed-in")
        let me = try StubAnswer.fixture("me-monthly.json", scenario: log)
        server.answer("GET", "/api/me", me, try me.needingConsent())
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", me)
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-under.json", scenario: "today-answers"))
        let app = launchApp(server, token: token)
        let snack = app.buttons["meal-3"]
        reach(snack, app)
        snack.tap()
        let ask = app.buttons["Delete meal"]
        reach(ask, app)
        ask.tap()
        let delete = app.buttons["Delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "Delete meal did not ask first")

        awayAndBack(app)
        XCTAssertTrue(checkBox("consent-health", app).waitForExistence(timeout: 15), "the new consent is not asked for")
        pause(1)
        snap("consent-under-a-question")
        XCTAssertTrue(delete.exists, "the question went")
        // A tap outside the question, in the page's left margin, puts it away.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3)).tap()
        XCTAssertTrue(delete.waitForNonExistence(timeout: 5), "the question could not be put away")
        snap("consent-after-a-question", after: 1)
        XCTAssertTrue(waitFor { !ask.isHittable }, "the meal can be deleted behind the consent")

        tick("consent-adult", app)
        tick("consent-health", app)
        agree(app)
        XCTAssertTrue(waitFor { app.navigationBars["Edit meal"].exists && ask.isHittable }, "agreeing did not give the editor back")
        XCTAssertFalse(delete.exists, "the question came back")
        XCTAssertTrue(server.requests("DELETE", "/api/meals/3").isEmpty, "the meal was deleted")
    }

    /// A barcode is being looked up when the new consent is found. The product comes, behind the consent,
    /// and the AI is asked for its usual serving only once the person has agreed.
    @MainActor
    func testTheAIIsNotAskedForAServingBehindTheConsent() throws {
        let log = "log-answers"
        let code = "0044000001247"
        let server = try startServer("product-answers", "barcode-answers")
        let me = try StubAnswer.fixture("me-monthly.json", scenario: log)
        // The third is asked for after the guess, an AI use.
        server.answer("GET", "/api/me", me, try me.needingConsent(), me)
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        server.answer("POST", "/api/me/consent", me)
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: log))
        let found = StubHold()
        server.answer(
            "GET", "/api/foods/barcode/\(code)",
            try .fixture("GET api_foods_barcode_\(code).json", scenario: "barcode-answers").held(by: found)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let barcode = app.buttons["Barcode: scan a packaged food"]
        reach(barcode, app)
        barcode.tap()
        let number = app.textFields["scan-typed"]
        XCTAssertTrue(number.waitForExistence(timeout: 10))
        number.tap()
        typeAndWait(code, into: number)
        app.toolbars.buttons["Done"].tap()
        let lookUp = app.buttons["Look it up"]
        reach(lookUp, app)
        lookUp.tap()
        XCTAssertTrue(waitFor { server.requests("GET", "/api/foods/barcode/\(code)").count == 1 }, "the number was not looked up")

        awayAndBack(app)
        XCTAssertTrue(checkBox("consent-health", app).waitForExistence(timeout: 15), "the new consent is not asked for")
        found.release()
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/foods/barcode/\(code)" } }, "the product did not come")
        pause(3) // for a request that must not come
        let guess = "/api/foods/barcode/\(code)/serving-guess"
        XCTAssertTrue(server.requests("POST", guess).isEmpty, "the AI was asked before the person agreed")

        tick("consent-adult", app)
        tick("consent-health", app)
        agree(app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "agreeing did not show the product")
        XCTAssertTrue(waitFor { server.requests("POST", guess).count == 1 }, "once agreed, the AI was not asked")
        XCTAssertTrue(waitFor { app.textFields["amount-field"].value as? String == "1" }, "the guess was not taken")
        XCTAssertEqual(server.requests("POST", guess).count, 1)
    }

    // MARK: Helpers

    private func weightAnswers(_ server: StubServer) -> Int {
        server.answered.filter { $0.method == "GET" && $0.target.hasPrefix("/api/weights") }.count
    }

    /// The box in a sheet, where the same box may be on the screen under it: the one that can be tapped.
    @MainActor
    private func inFront(_ id: String, _ app: XCUIApplication) -> XCUIElement {
        let boxes = app.descendants(matching: .any).matching(identifier: id)
        XCTAssertTrue(waitFor { boxes.allElementsBoundByIndex.contains { $0.isHittable } }, "\(id) cannot be tapped in the sheet")
        return boxes.allElementsBoundByIndex.first { $0.isHittable } ?? boxes.firstMatch
    }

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
