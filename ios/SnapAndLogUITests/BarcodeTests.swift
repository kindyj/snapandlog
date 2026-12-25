import XCTest

/// "Scan a barcode" (BarcodeView) and where each answer leads, on the real server's answers kept in
/// Fixtures/barcode-answers and, for the label saved, Fixtures/label-answers (docs/ios.md, "Scan a barcode",
/// "Nutrition label" and "How much you ate"). The account and the day
/// come from Fixtures/log-answers, set in code: an account with no AI uses left, so the Log screen is short
/// and Barcode is clear of its foot. The simulator has no camera; `SNAPLOG_TEST_SCAN` stands in for it. The
/// amount screen's expected words and numbers are the page's own (`AmountPage` in the core package's tests).
final class BarcodeTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "barcode-answers"

    /// With no camera: said, with nothing to try again. Nothing typed sends nothing; a short number, a
    /// wrong one and a full server are said under the number; a product is looked up behind the busy
    /// screen and shown on the amount screen; Back from it is the Log screen.
    @MainActor
    func testTypingANumber() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        // Out until the test has looked at the busy screen and tried to leave it.
        let lookup = StubHold()
        server.answer(
            "GET", "/api/foods/barcode/051500255162",
            try .fixture("GET api_foods_barcode_051500255162.json", scenario: answers).held(by: lookup)
        )
        let app = launchApp(server, token: token)
        openTheScanScreen(app)

        let note = app.staticTexts["scan-note"]
        XCTAssertTrue(waitFor { note.exists && note.label == "No camera was found. Type the number instead." }, "no camera was not said")
        snap("barcode-no-camera", after: 1)
        XCTAssertFalse(app.buttons["Use the camera again"].exists, "a camera that is not there is offered again")
        XCTAssertFalse(app.descendants(matching: .any)["scan-box"].exists, "the camera's box is shown with no camera")

        // Nothing typed: nothing is sent, it is said under the field, and the cursor goes there.
        app.buttons["Look it up"].tap()
        let field = app.textFields["scan-typed"]
        let missing = app.staticTexts["Type the number under the barcode."]
        assertSaidInSight(missing, app)
        snap("barcode-typed-missing", after: 1)
        XCTAssertTrue(waitForFocus(field), "the field was not given the cursor")
        app.typeText("1234567")
        XCTAssertTrue(waitFor { field.value as? String == "1234567" }, "the field holds \(String(describing: field.value))")
        XCTAssertTrue(waitFor { !missing.exists }, "still said of a number that is typed")
        pressLookItUp(app)
        let short = "A barcode number has 8 to 14 digits. Type all of them, including the small ones at each end."
        XCTAssertTrue(app.staticTexts[short].waitForExistence(timeout: 5), "a short number was not refused")

        retype("051500255163", into: field, app)
        pressLookItUp(app)
        let wrong = app.staticTexts["That barcode number is not right. Check the digits."].waitForExistence(timeout: 10)
        snap("barcode-wrong-number", after: 1)
        XCTAssertTrue(wrong, "the server's refusal was not said")
        XCTAssertTrue(app.navigationBars["Scan a barcode"].exists, "a refusal left the scan screen")

        retype("5901234123488", into: field, app)
        pressLookItUp(app)
        XCTAssertTrue(
            text(app, "The server's disk is full, so nothing can be saved, changed or deleted right now. What is already saved is still there. Please try again later.")
                .waitForExistence(timeout: 10),
            "the full server was not said"
        )

        retype("051500255162", into: field, app)
        pressLookItUp(app)
        // The overlay's words may be read together with its spinner, so they are matched within its label.
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Looking up the barcode")).firstMatch
        let covered = busy.waitForExistence(timeout: 10)
        snap("barcode-looking-up")
        XCTAssertTrue(covered, "the busy screen was not shown")
        let back = app.navigationBars["Scan a barcode"].buttons.firstMatch
        XCTAssertTrue(waitFor { !(back.exists && back.isHittable) }, "Back could be pressed while the lookup was out")
        swipeBackFromTheEdge(app)
        swipeBackInThePage(app)
        pause(1)
        XCTAssertFalse(app.navigationBars["Log a food"].exists, "a swipe left while the lookup was out")
        XCTAssertTrue(busy.exists, "the busy screen went before the lookup was answered")

        lookup.release()
        let product = app.navigationBars["Scanned food"].waitForExistence(timeout: 30)
        snap("barcode-product", after: 1)
        XCTAssertTrue(product, "the product was not shown")
        for line in [
            "Creamy Peanut Butter", "Jif", "Numbers from Open Food Facts.",
            "Per 100 g: 588 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g).", "Barcode 0051500255162",
        ] {
            XCTAssertTrue(app.staticTexts[line].exists, "not shown: \(line)")
        }
        // A text with links in it may be shown to the tests as something other than a static text.
        let credit = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Contains information from Open Food Facts contributors"))
        XCTAssertTrue(credit.firstMatch.exists, "Open Food Facts is not credited")
        XCTAssertEqual(app.textFields["amount-field"].value as? String, "1", "the amount screen did not start at one serving")

        backToTheLogScreen(from: "Scanned food", app)
        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "Back from the Log screen was not Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/foods/barcode/051500255163 400", "GET /api/foods/barcode/5901234123488 507",
            "GET /api/foods/barcode/051500255162 200", "GET /api/days/\(today) 200",
        ])
    }

    /// Each screen an answer that is not a product leads to, in the page's words: "New product", for a lookup
    /// the limit stopped (the server's words, whole, as the screen's error); the question for a store's own
    /// number a food database knows, whose No leads to "The store's own barcode", whose "No label?" goes back
    /// to the Log screen; and that screen for a food weighed in the store. LabelTests has a barcode nobody
    /// knows; the words for the other answers are tested in SnapLogCore (NutritionLabelTests). The account
    /// has no AI uses left, so the label screen says so in place of the photos and offers only to type the
    /// label in (LabelTests has the photos). Typed in for the weighed food, the numbers are kept under its
    /// barcode and lead to the amount screen at one serving.
    @MainActor
    func testWhereEachAnswerLeads() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer("PUT", "/api/foods/barcode/212345019955", try .fixture("save-weighed.json", scenario: "label-answers"))
        let app = launchApp(server, token: token)

        openTheScanScreen(app)
        lookUp("5901234130097", app)
        let notAsked = app.navigationBars["New product"].waitForExistence(timeout: 10)
        snap("barcode-not-asked", after: 1)
        XCTAssertTrue(notAsked)
        XCTAssertTrue(text(app, "Barcode 5901234130097 could not be looked up just now. Photograph its nutrition label and the AI will read the numbers. You check them, and they are kept for the next time you scan it.").exists)
        XCTAssertTrue(text(app, "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.").exists, "the limit's words were not said whole")
        // No AI use left: said in place of the photos (the page's `aiOutNotice`), and the label can still
        // be typed in.
        XCTAssertTrue(app.staticTexts["No AI uses left for now"].exists, "the account's AI uses were not said")
        XCTAssertFalse(app.buttons["Read the label with AI"].exists, "the AI is offered with no use left")
        XCTAssertFalse(app.buttons["label-pick-label"].exists, "the photos are offered with no use left")
        XCTAssertTrue(app.buttons["Skip the AI and type the label in myself"].exists)
        XCTAssertTrue(app.buttons["No label? Estimate it from a photo instead"].exists)
        backToTheLogScreen(from: "New product", app)

        openTheScanScreen(app)
        lookUp("00125307", app)
        let question = app.navigationBars["Is this your food?"].waitForExistence(timeout: 10)
        snap("barcode-question", after: 1)
        XCTAssertTrue(question, "a store's own number a database knows did not lead to the question")
        XCTAssertTrue(text(app, "This barcode is a store's own number, and another store can use the same number for a different food. Check the name against your package.").exists)
        for line in ["Open Food Facts lists barcode 00125307 as:", "Blueberries", "Trader Joe's"] {
            XCTAssertTrue(app.staticTexts[line].exists, "not shown: \(line)")
        }
        XCTAssertTrue(app.buttons["Yes, that is what I have"].exists)
        XCTAssertTrue(text(app, "Yes keeps these numbers for you alone, for the next time you scan this barcode.").exists)

        // No: the label screen for the store's own barcode, with the page's reason.
        app.buttons["No, it is something else"].tap()
        let no = app.navigationBars["The store's own barcode"].waitForExistence(timeout: 10)
        snap("barcode-question-no", after: 1)
        XCTAssertTrue(no, "No did not lead to the store's own barcode")
        XCTAssertTrue(text(app, "This barcode is a store's own number, and another store can use the same number for a different food. So the food database's answer is for someone else's food.").exists)
        XCTAssertTrue(text(app, "If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. They are kept for you alone, for the next time you scan this barcode.").exists)
        let noLabel = app.buttons["No label? Estimate it from a photo instead"]
        reach(noLabel, app)
        noLabel.tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 10), "No label? did not go back to the Log screen")

        // The weighed food's label, typed in: kept under its barcode, then the amount screen.
        openTheScanScreen(app)
        lookUp("212345019955", app)
        let weighed = app.navigationBars["The store's own barcode"].waitForExistence(timeout: 10)
        snap("barcode-weighed", after: 1)
        XCTAssertTrue(weighed, "a barcode weighed in the store did not lead to the store's own barcode")
        XCTAssertTrue(starts(app, "In the US and Canada, a barcode that starts with 2 is printed by the store").exists)
        XCTAssertTrue(text(app, "If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. They are kept for you alone, under this barcode. A package with another price has another barcode.").exists)
        XCTAssertTrue(app.buttons["No label? Estimate it from a photo instead"].exists)
        let typeItIn = app.buttons["Skip the AI and type the label in myself"]
        reach(typeItIn, app)
        typeItIn.tap()
        XCTAssertTrue(app.navigationBars["Check the label"].waitForExistence(timeout: 10), "the form did not open")
        for (id, value) in [
            ("label-name", "Deli turkey"), ("label-printed", "2 oz (56g)"), ("label-amount", "56"),
            ("label-kcal", "56"), ("label-protein", "11.2"), ("label-carbs", "1.12"), ("label-fat", "0.56"),
        ] {
            let field = app.textFields[id]
            reach(field, app)
            field.tap()
            typeAndWait(value, into: field)
            putTheKeyboardAway(app)
        }
        let save = app.buttons["Save this product"]
        reach(save, app)
        snap("barcode-label-typed", after: 1)
        save.tap()
        let saved = app.navigationBars["Scanned food"].waitForExistence(timeout: 10)
        snap("barcode-label-saved", after: 1)
        XCTAssertTrue(saved, "saved, the amount screen did not open")
        for line in ["Deli turkey", "Numbers from a label you photographed.", "Barcode 0212345019955"] {
            XCTAssertTrue(app.staticTexts[line].exists, "not shown: \(line)")
        }
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 56 g", kcal: "56 kcal", detail: "56 g. Protein 11.2 g, carbs 1.1 g, fat 0.6 g.")
        backToTheLogScreen(from: "Scanned food", app)
        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "Back from the Log screen was not Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        // The page's body for the form as typed (`save` in `viewLabelForm`).
        let put = try XCTUnwrap(server.requests("PUT", "/api/foods/barcode/212345019955").first)
        XCTAssertEqual(
            body(put) as NSDictionary,
            try json(#"{"brand":"","carbs_100g":2,"fat_100g":1,"kcal_100g":100,"name":"Deli turkey","protein_100g":20,"serving_g":56,"serving_text":"2 oz (56g)","source":"label","unit":"g"}"#)
        )
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/foods/barcode/5901234130097 429",
            "GET /api/foods/barcode/00125307 200", "GET /api/foods/barcode/212345019955 404",
            "PUT /api/foods/barcode/212345019955 200", "GET /api/days/\(today) 200",
        ])
    }

    /// The amount screen. A product with no serving starts empty, in grams, and says so once the AI, asked
    /// for one, has none (ProductExtrasTests has a guess). Peanut butter
    /// starts at one serving; the field selects what it holds when tapped, so "2" replaces it; a change of
    /// unit converts the amount; emptied or 0, Add sends nothing, says why and puts the cursor in the field;
    /// a refusal is said in the card; added, Today comes back and loads the day again. Each step's words and numbers,
    /// and the body sent, are the page's own for the same steps (`AmountPage.steps`, `stepsBody`, which also
    /// go through grams).
    @MainActor
    func testHowMuchYouAte() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer(
            "POST", "/api/meals",
            try .fixture("meal-day-full.json", scenario: answers), try .fixture("POST api_meals.json", scenario: answers)
        )
        server.answer(
            "POST", "/api/foods/barcode/0044000001247/serving-guess", try .fixture("guess-none.json", scenario: "product-answers")
        )
        let app = launchApp(server, token: token)

        openTheScanScreen(app)
        lookUp("0044000001247", app)
        let oats = app.navigationBars["Scanned food"].waitForExistence(timeout: 10)
        let line = app.staticTexts["amount-serving"]
        let noServing = "No serving size is known for this product, so there is no amount to start from. Type how much you ate, or give the serving size from the package."
        let said = waitFor { line.exists && line.label == noServing }
        snap("barcode-amount-no-serving", after: 1)
        XCTAssertTrue(oats, "the product with no serving was not shown")
        XCTAssertTrue(said, "not said: \(noServing)")
        XCTAssertEqual(app.staticTexts["amount-kcal"].label, "Enter how much you ate.")
        XCTAssertTrue(unitShown("Grams", app), "a product with no serving did not start in grams")
        backToTheLogScreen(from: "Scanned food", app)

        openTheScanScreen(app)
        lookUp("051500255162", app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the product was not shown")
        let field = app.textFields["amount-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        snap("barcode-amount", after: 1)
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 32 g", kcal: "188 kcal", detail: "32 g. Protein 7 g, carbs 7 g, fat 16 g.")
        XCTAssertTrue(app.buttons["Add it to today"].exists)
        XCTAssertFalse(app.staticTexts["amount-serving"].exists, "a printed serving was said to be unknown or a guess")

        // Tapped, the field selects its "1", so what is typed replaces it.
        field.tap()
        field.typeText("2")
        expectStep(app, amount: "2", unit: "Servings", note: "1 serving is 32 g", kcal: "376 kcal", detail: "64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g.")
        putTheKeyboardAway(app)

        chooseUnit("Ounces", app)
        expectStep(app, amount: "2.258", unit: "Ounces", note: "1 oz is 28.3 g", kcal: "376 kcal", detail: "64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g.")
        snap("barcode-amount-ounces", after: 1)

        // Emptied, there is nothing to add: Add sends nothing, says so under the field and puts the cursor
        // in it. A 0 is not called missing.
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        XCTAssertTrue(waitFor { app.staticTexts["amount-kcal"].label == "Enter how much you ate." }, "an empty field still has calories")
        XCTAssertFalse(app.staticTexts["amount-detail"].exists)
        putTheKeyboardAway(app)
        let add = app.buttons["Add it to today"]
        reach(add, app)
        add.tap()
        let missing = app.staticTexts["Type how much you ate."]
        assertSaidInSight(missing, app)
        snap("barcode-amount-missing", after: 1)
        XCTAssertTrue(server.requests("POST", "/api/meals").isEmpty, "Add sent a meal with no amount")
        XCTAssertTrue(waitForFocus(field), "Add did not put the cursor in the amount")
        app.typeText("0")
        XCTAssertTrue(waitFor { !missing.exists }, "still said of an amount that is typed")
        putTheKeyboardAway(app)
        reach(add, app)
        add.tap()
        let zero = app.staticTexts["The amount must be a number above 0."]
        assertSaidInSight(zero, app)
        XCTAssertTrue(server.requests("POST", "/api/meals").isEmpty, "Add sent a meal of 0")
        XCTAssertTrue(waitForFocus(field), "Add did not put the cursor in the amount of 0")
        app.typeText("3")
        XCTAssertTrue(waitFor { !zero.exists }, "still said once another amount is typed")
        expectStep(app, amount: "3", unit: "Ounces", note: "1 oz is 28.3 g", kcal: "500 kcal", detail: "85 g. Protein 18.7 g, carbs 18.7 g, fat 42.5 g.")
        putTheKeyboardAway(app)

        let dinner = app.buttons["Dinner"]
        reach(dinner, app)
        dinner.tap()
        XCTAssertTrue(dinner.isSelected, "Dinner was not pressed")
        reach(add, app)
        add.tap()
        let refused = text(app, "A day can hold 100 meals, and this day is full.").waitForExistence(timeout: 10)
        snap("barcode-amount-refused", after: 1)
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertTrue(app.navigationBars["Scanned food"].exists, "a refusal left the amount screen")

        reach(add, app)
        add.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "added, the screen did not close back to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        // Both times, the page's body for these steps (`AmountPage.stepsBody`), on today.
        let expected = try json(#"{"day":"\#(today)","items":[{"calories":500,"carbs_g":18.7,"fat_g":42.5,"grams":85,"name":"Creamy Peanut Butter","portion":"3 oz (85 g)","protein_g":18.7}],"note":"","slot":"dinner","source":"manual","title":"Creamy Peanut Butter"}"#)
        let meals = server.requests("POST", "/api/meals")
        XCTAssertEqual(meals.count, 2)
        for meal in meals {
            XCTAssertEqual(body(meal) as NSDictionary, expected)
        }
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/foods/barcode/0044000001247 200", "POST /api/foods/barcode/0044000001247/serving-guess 200",
            "GET /api/foods/barcode/051500255162 200", "POST /api/meals 429", "POST /api/meals 201", "GET /api/days/\(today) 200",
        ])
    }

    /// "Is this your food?": Yes refused is said above Yes; Yes again, behind the busy screen, keeps the
    /// answer as the person's own and opens the amount screen on that copy; Add puts it on the day. Each
    /// Yes sends back the id of the answer shown.
    @MainActor
    func testIsThisYourFood() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer(
            "POST", "/api/foods/barcode/00125307/keep",
            try .fixture("keep-gone.json", scenario: answers),
            try .fixture("POST api_foods_barcode_00125307_keep.json", scenario: answers).delayed(by: 3)
        )
        let app = launchApp(server, token: token)
        openTheScanScreen(app)
        lookUp("00125307", app)
        XCTAssertTrue(app.navigationBars["Is this your food?"].waitForExistence(timeout: 10), "the question was not asked")

        let yes = app.buttons["Yes, that is what I have"]
        reach(yes, app)
        yes.tap()
        let gone = text(app, "That answer is no longer here. Scan the barcode again.").waitForExistence(timeout: 10)
        snap("barcode-question-yes-refused", after: 1)
        XCTAssertTrue(gone, "Yes refused was not said")
        XCTAssertTrue(app.navigationBars["Is this your food?"].exists, "a refusal left the question")

        reach(yes, app)
        yes.tap()
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving")).firstMatch
        XCTAssertTrue(busy.waitForExistence(timeout: 3), "the busy screen was not shown")
        let kept = app.navigationBars["Scanned food"].waitForExistence(timeout: 15)
        snap("barcode-kept", after: 1)
        XCTAssertTrue(kept, "Yes did not lead to the amount screen")
        for line in ["Blueberries", "Trader Joe's", "Numbers from Open Food Facts.", "Barcode 00125307", "1 serving is 140 g"] {
            XCTAssertTrue(app.staticTexts[line].exists, "not shown: \(line)")
        }
        XCTAssertFalse(text(app, "That answer is no longer here. Scan the barcode again.").exists, "the refusal stayed")
        XCTAssertEqual(app.staticTexts["amount-kcal"].label, "80 kcal")
        XCTAssertEqual(app.staticTexts["amount-detail"].label, "140 g. Protein 1 g, carbs 20.3 g, fat 0.4 g.")

        let snacks = app.buttons["Snacks"]
        reach(snacks, app)
        snacks.tap()
        XCTAssertTrue(snacks.isSelected, "Snacks was not pressed")
        let add = app.buttons["Add it to today"]
        reach(add, app)
        add.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "added, the screen did not close back to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        for request in server.requests("POST", "/api/foods/barcode/00125307/keep") {
            XCTAssertEqual(body(request) as NSDictionary, ["offer": "6967a10e-a59b-44d6-b9fd-2b5b40e4e478"] as NSDictionary)
        }
        // `keptServing` in `AmountPage.adds`, on today.
        let meal = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        XCTAssertEqual(
            body(meal) as NSDictionary,
            try json(#"{"day":"\#(today)","items":[{"calories":80,"carbs_g":20.3,"fat_g":0.4,"grams":140,"name":"Blueberries","portion":"1 serving (140 g)","protein_g":1}],"note":"","slot":"snack","source":"manual","title":"Blueberries"}"#)
        )
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/foods/barcode/00125307 200", "POST /api/foods/barcode/00125307/keep 409",
            "POST /api/foods/barcode/00125307/keep 200", "POST /api/meals 201", "GET /api/days/\(today) 200",
        ])
    }

    /// Another person's label: "Report these numbers" under the warning. Refused, the server's words are said and
    /// it can be pressed again; taken, the screen says so in its place, and so it does the next time the
    /// barcode is scanned.
    @MainActor
    func testReportingAnotherPersonsLabel() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        let label = "/api/foods/barcode/5901234123457"
        server.answer(
            "GET", label, try .fixture("GET api_foods_barcode_5901234123457.json", scenario: answers),
            try .fixture("label-reported.json", scenario: answers)
        )
        server.answer(
            "POST", "\(label)/report", try .fixture("report-gone.json", scenario: answers),
            try .fixture("POST api_foods_barcode_5901234123457_report.json", scenario: answers)
        )
        let app = launchApp(server, token: token)
        openTheScanScreen(app)
        lookUp("5901234123457", app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the label was not shown")
        XCTAssertTrue(app.staticTexts["Nobody has checked these. Compare them with your package before you trust them."].exists)
        let report = app.buttons["Report these numbers"]
        let done = app.staticTexts["You reported these numbers. We will look at them."]
        XCTAssertTrue(report.exists, "the label cannot be reported")
        XCTAssertFalse(done.exists)
        snap("barcode-others-label", after: 1)

        report.tap()
        XCTAssertTrue(
            text(app, "These numbers are no longer shown to other people, so there is nothing to report.").waitForExistence(timeout: 10),
            "the refusal was not said"
        )
        report.tap()
        XCTAssertTrue(done.waitForExistence(timeout: 10), "the report was not said to be made")
        XCTAssertFalse(report.exists, "a label reported is offered again")
        snap("barcode-label-reported", after: 1)
        for request in server.requests("POST", "\(label)/report") {
            XCTAssertEqual(body(request) as NSDictionary, ["label_id": 7] as NSDictionary)
        }

        backToTheLogScreen(from: "Scanned food", app)
        openTheScanScreen(app)
        lookUp("5901234123457", app)
        XCTAssertTrue(done.waitForExistence(timeout: 10), "scanned again, the label is not said to be reported")
        XCTAssertFalse(report.exists)
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET \(label) 200", "POST \(label)/report 404",
            "POST \(label)/report 201", "GET \(label) 200",
        ])
    }

    /// The camera's stand-in: a web link is said under the camera, with "Photograph the label" under the
    /// line; a typed number the server refuses turns the camera off, with "Use the camera again" and the
    /// offer still there; started again, the offer stays, a case's barcode is said, and a frame with a
    /// grocery barcode beside a QR Code holding another product's number looks up the grocery barcode.
    @MainActor
    func testTheCamerasCodes() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        // Each frame is in view for 2 s. The first start shows only the link, for 20 s, so nothing is looked
        // up while the number is typed, however long that takes. The second shows the link for 20 s, then
        // the case for 6 s, then the grocery barcode beside a QR Code with another product's number.
        let link = #"[["qr","https://example.com/menu"]]"#
        let box = #"[["itf14","10012345678902"]]"#
        let first = "[" + Array(repeating: link, count: 10).joined(separator: ",") + "]"
        let second = "[" + (Array(repeating: link, count: 10) + Array(repeating: box, count: 3)).joined(separator: ",")
            + #",[["qr","https://id.gs1.org/01/04006381333931"],["ean13","0051500255162"]]]"#
        let app = launchApp(server, token: token, environment: [LaunchSetting.scan: "[\(first),\(second)]"])
        openTheScanScreen(app)

        let note = app.staticTexts["scan-note"]
        let linkNote = "That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label."
        let offer = app.buttons["Photograph the label"]
        XCTAssertTrue(waitFor { note.exists && note.label == linkNote }, "the web link was not said")
        XCTAssertTrue(offer.waitForExistence(timeout: 5), "the label was not offered under the line")
        XCTAssertTrue(app.descendants(matching: .any)["scan-box"].exists, "the camera's box is not shown")
        XCTAssertFalse(app.buttons["Use the camera again"].exists, "the camera is offered again while it is on")
        snap("barcode-camera-link")

        // A refusal turns the camera off, as a lookup does, and it can be started again.
        let field = app.textFields["scan-typed"]
        retype("051500255163", into: field, app)
        pressLookItUp(app)
        XCTAssertTrue(app.staticTexts["That barcode number is not right. Check the digits."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Use the camera again"].waitForExistence(timeout: 5), "the camera cannot be started again")
        XCTAssertFalse(app.descendants(matching: .any)["scan-box"].exists, "the camera's box is shown with the camera off")
        XCTAssertTrue(offer.exists, "the label's offer went with the camera")
        snap("barcode-camera-off", after: 1)

        // Started again, the offer stays, as the page's flag stays until its scan screen opens again.
        app.buttons["Use the camera again"].tap()
        XCTAssertTrue(waitFor { note.exists && note.label == linkNote }, "the camera did not start again")
        XCTAssertTrue(offer.exists, "the label's offer went when the camera started again")
        XCTAssertFalse(app.staticTexts["That barcode number is not right. Check the digits."].exists, "the refusal stayed")
        let caseNote = "That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead."
        XCTAssertTrue(waitFor(timeout: 30) { note.exists && note.label == caseNote }, "the case's barcode was not said")
        snap("barcode-camera-case")

        let product = app.navigationBars["Scanned food"].waitForExistence(timeout: 15)
        snap("barcode-camera-product", after: 1)
        XCTAssertTrue(product, "the grocery barcode was not looked up")
        XCTAssertTrue(app.staticTexts["Barcode 0051500255162"].exists)
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/foods/barcode/051500255163 400", "GET /api/foods/barcode/0051500255162 200",
        ])
    }

    /// The camera stops when the app goes to the background and starts again when it comes back to the
    /// scan screen, as the page does on `visibilitychange`. Back from the home screen, the stand-in's frames
    /// play again from the first, which shows nothing, so the hint comes back before the web link is said
    /// again. Without a new start the link would stay in view, and said, for half a minute more. Then
    /// "Photograph the label", under the line, stops the camera and opens the label screen for a food with
    /// no barcode.
    @MainActor
    func testTheCameraStopsInTheBackground() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        // From each start of the camera: nothing in view for 6 s, then a web link for 40 s.
        let link = #"[["qr","https://example.com/menu"]]"#
        let frames = "[" + (Array(repeating: "[]", count: 3) + Array(repeating: link, count: 20)).joined(separator: ",") + "]"
        let app = launchApp(server, token: token, environment: [LaunchSetting.scan: frames])
        openTheScanScreen(app)

        let note = app.staticTexts["scan-note"]
        let hint = "Hold the barcode inside the box."
        let linkNote = "That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label."
        XCTAssertTrue(waitFor { note.exists && note.label == hint }, "the camera did not start")
        XCTAssertTrue(waitFor(timeout: 15) { note.exists && note.label == linkNote }, "the web link was not said")

        XCUIDevice.shared.press(.home)
        pause(2)
        app.activate()
        XCTAssertTrue(waitFor(timeout: 5) { note.exists && note.label == hint }, "back from the background, the camera did not start again")
        snap("barcode-camera-back")
        XCTAssertTrue(app.descendants(matching: .any)["scan-box"].exists, "the camera's box is not shown")
        XCTAssertFalse(app.buttons["Use the camera again"].exists, "the camera is offered again while it is on")
        XCTAssertTrue(waitFor(timeout: 15) { note.exists && note.label == linkNote }, "the frames did not play again from the first")

        let offer = app.buttons["Photograph the label"]
        reach(offer, app)
        offer.tap()
        let label = app.navigationBars["Nutrition label"].waitForExistence(timeout: 10)
        snap("barcode-camera-label", after: 1)
        XCTAssertTrue(label, "Photograph the label did not open the label screen")
        XCTAssertTrue(waitFor { !app.descendants(matching: .any)["scan-box"].exists }, "the camera stayed on")
        XCTAssertTrue(text(app, "Photograph the Nutrition Facts label and the AI will read the numbers. You check them, then say how much you ate. This food has no barcode, so the numbers are not kept for next time.").exists)
        backToTheLogScreen(from: "Nutrition label", app)

        // The scan screen asked for nothing: the account was asked for at launch and on the return, as on
        // any screen. Whether Today, under it, asks for its day again then is Today's business, so its
        // requests are left out.
        XCTAssertEqual(sent(server).filter { !$0.hasPrefix("GET /api/days/") }, ["GET /api/me 200", "GET /api/me 200"])
    }

    // MARK: Helpers

    /// The account with no AI uses left, and the phone's today, empty.
    @MainActor
    private func answerTheAccount(_ server: StubServer, _ today: String) {
        do {
            server.answer("GET", "/api/me", try .fixture("me-seat-none-left.json", scenario: "log-answers"))
            server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "log-answers"))
        } catch {
            XCTFail("log-answers: \(error)")
        }
    }

    /// From Today or the Log screen, the scan screen.
    @MainActor
    private func openTheScanScreen(_ app: XCUIApplication) {
        if !app.navigationBars["Log a food"].exists {
            XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
            app.buttons["Log a food"].tap()
        }
        let barcode = app.buttons["Barcode: scan a packaged food"]
        XCTAssertTrue(barcode.waitForExistence(timeout: 10), "no Barcode on the Log screen")
        barcode.tap()
        XCTAssertTrue(app.navigationBars["Scan a barcode"].waitForExistence(timeout: 10), "Barcode did not open the scan screen")
    }

    /// Types the number and looks it up.
    @MainActor
    private func lookUp(_ code: String, _ app: XCUIApplication) {
        let field = app.textFields["scan-typed"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        retype(code, into: field, app)
        pressLookItUp(app)
    }

    /// Empties the field and types this instead. The tap is at the field's end, so the cursor is after
    /// what it holds; an empty field reads as its placeholder, whose length in deletes does no harm.
    @MainActor
    private func retype(_ text: String, into field: XCUIElement, _ app: XCUIApplication) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let typed = (field.value as? String) ?? ""
        replaceText(in: field, deleting: typed.count, with: text)
    }

    /// "Look it up", with the keyboard put away first: under the camera's box the button can be under it.
    @MainActor
    private func pressLookItUp(_ app: XCUIApplication) {
        putTheKeyboardAway(app)
        let button = app.buttons["Look it up"]
        reach(button, app)
        button.tap()
    }

    /// The keyboard's Done, when the keyboard is up.
    @MainActor
    private func putTheKeyboardAway(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    /// Back from a screen the lookup led to: the Log screen.
    @MainActor
    private func backToTheLogScreen(from title: String, _ app: XCUIApplication) {
        app.navigationBars[title].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 10), "Back from \(title) was not the Log screen")
    }

    /// The amount screen's unit menu. A menu is shown to the tests as a button named for its choice, which
    /// may not carry the picker's identifier.
    @MainActor
    private func unitMenu(_ app: XCUIApplication) -> XCUIElement {
        let units = ["Servings", "Tbsp", "Grams", "Ounces"]
        return app.buttons.matching(NSPredicate(format: "identifier == %@ OR label IN %@", "amount-unit", units)).firstMatch
    }

    /// The unit menu shows this unit.
    @MainActor
    private func unitShown(_ unit: String, _ app: XCUIApplication) -> Bool {
        let menu = unitMenu(app)
        return menu.waitForExistence(timeout: 5) && (menu.label.contains(unit) || (menu.value as? String)?.contains(unit) == true)
    }

    /// Chooses a unit from the amount screen's menu. Its choices are buttons or menu items, as iOS shows them.
    @MainActor
    private func chooseUnit(_ unit: String, _ app: XCUIApplication) {
        let menu = unitMenu(app)
        reach(menu, app)
        menu.tap()
        let asButton = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", unit, "amount-unit")).firstMatch
        let asItem = app.menuItems[unit]
        XCTAssertTrue(waitFor(timeout: 5) { asButton.exists || asItem.exists }, "the units did not open")
        (asItem.exists ? asItem : asButton).tap()
    }

    /// The amount screen shows this: the field's text, the unit, the line on what one of it weighs (nil
    /// for none), the calories, and the grams and macros under them.
    @MainActor
    private func expectStep(
        _ app: XCUIApplication, amount: String, unit: String, note: String?, kcal: String, detail: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let field = app.textFields["amount-field"]
        XCTAssertTrue(
            waitFor(timeout: 5) { field.value as? String == amount },
            "the field holds \(String(describing: field.value)), not \(amount)", file: file, line: line
        )
        XCTAssertTrue(unitShown(unit, app), "the unit shown is not \(unit)", file: file, line: line)
        if let note {
            XCTAssertTrue(app.staticTexts[note].exists, "not shown: \(note)", file: file, line: line)
        }
        XCTAssertEqual(app.staticTexts["amount-kcal"].label, kcal, file: file, line: line)
        XCTAssertEqual(app.staticTexts["amount-detail"].label, detail, file: file, line: line)
    }

    /// A JSON object, for comparing a body sent with the one expected.
    private func json(_ text: String) throws -> NSDictionary {
        try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary)
    }

    /// A text by its words, however long (a subscript query of more than 128 characters throws).
    @MainActor
    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
    }

    /// A text by the start of its words.
    @MainActor
    private func starts(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
    }
}
