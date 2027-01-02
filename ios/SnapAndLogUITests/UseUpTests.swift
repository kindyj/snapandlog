import XCTest

/// "Use up what's left" (UseUpView), on the real server's answers kept in Fixtures/use-up-answers (docs/ios.md,
/// "Use up the N left: the screen"). The account and the day come from Fixtures/log-answers, an empty day
/// with a goal of 2,000, so all of it is left; the products from Fixtures/barcode-answers. The numbers are
/// the page's own functions' for the same steps. The simulator has no camera, so barcodes are typed.
final class UseUpTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "use-up-answers"

    /// Two foods from one lookup: the lookup with no food named, then behind the busy screen; the slider
    /// opens where the split is and moves both foods; a weight typed holds that food and the other follows;
    /// Keep; a refusal of Add; then saved with the lookup it came from, and Today.
    @MainActor
    func testTwoFoods() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        try answerTheAccount(server, today)
        server.answer("GET", "/api/foods/lookups", try .fixture("lookups-none.json", scenario: answers))
        // Out until the test has looked at the screen meanwhile.
        let looking = StubHold()
        server.answer("POST", "/api/foods/lookup", try .fixture("lookup-two.json", scenario: answers).held(by: looking))
        server.answer(
            "POST", "/api/meals",
            try .fixture("meal-day-full.json", scenario: "barcode-answers"), try .fixture("meal-saved.json", scenario: answers)
        )
        let app = launchApp(server, token: token)

        let button = app.buttons["Use up the 2,000 left"]
        let offered = button.waitForExistence(timeout: 30)
        snap("use-up-today", after: 1)
        XCTAssertTrue(offered, "Today does not offer the calories left")
        button.tap()
        let opened = app.navigationBars["Use up what's left"].waitForExistence(timeout: 10)
        let note = app.staticTexts["lookups-note"]
        let empty = "Foods you look up with the AI are kept here, so the same food again uses no AI."
        let listed = waitFor { note.exists && note.label == empty }
        snap("use-up-open", after: 1)
        XCTAssertTrue(opened, "the screen did not open")
        XCTAssertTrue(listed, "the empty list was not said")
        XCTAssertEqual(app.textFields["use-up-calories"].value as? String, "2000")
        XCTAssertTrue(text(app, "Name a food to see how many grams of it fit in the calories you have left.").exists)
        XCTAssertEqual(app.staticTexts["use-up-ai"].label, "3 of 3 free AI uses left this month.")

        // No food named: nothing is sent, and the cursor goes to the field.
        let food = app.textFields["use-up-food"]
        app.buttons["Look it up with AI"].tap()
        XCTAssertTrue(waitForFocus(food), "the food was not given the cursor")
        XCTAssertTrue(app.staticTexts["Type a food."].waitForExistence(timeout: 5), "what is missing was not said")
        snap("use-up-empty-food", after: 1)
        XCTAssertTrue(server.requests("POST", "/api/foods/lookup").isEmpty, "a lookup of nothing was sent")
        app.typeText("cherry ice cream with nutella")
        XCTAssertTrue(waitFor { food.value as? String == "cherry ice cream with nutella" }, "the food holds \(String(describing: food.value))")
        putTheKeyboardAway(app)
        tap(app.buttons["Look it up with AI"], app)
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Looking it up")).firstMatch
        let covered = busy.waitForExistence(timeout: 10)
        snap("use-up-looking")
        XCTAssertTrue(covered, "the busy screen was not shown")
        swipeBackFromTheEdge(app)
        looking.release()

        // The slider opens at the two weights shown, not in the middle, and nothing is kept.
        let ice = app.textFields["use-up-grams-0"]
        let nutella = app.textFields["use-up-grams-1"]
        XCTAssertTrue(ice.waitForExistence(timeout: 15), "the two foods were not shown")
        XCTAssertTrue(app.buttons["Look up another food"].exists)
        XCTAssertFalse(app.buttons["I have the label, so I will enter its calories"].exists)
        let slider = app.sliders["use-up-slider"]
        reach(slider, app)
        snap("use-up-two-foods", after: 1)
        expectGrams(app, "463", "198")
        XCTAssertEqual(slider.normalizedSliderPosition, 0.3, accuracy: 0.02, "the slider did not open at the split")
        XCTAssertEqual(slider.label, "Split between Cherry ice cream and Nutella")
        XCTAssertEqual(app.staticTexts["use-up-measure-0"].label, "about 7 scoops")
        XCTAssertEqual(app.staticTexts["use-up-row-kcal-1"].label, "1,069 kcal")
        XCTAssertEqual(app.staticTexts["use-up-detail"].label, "Protein 28.1 g, carbs 225.9 g, fat 112.3 g.")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "1,995 kcal")).firstMatch.exists, "no total")
        XCTAssertEqual(keepWords(app), [false, false])

        // Moved, both foods follow. First up from the bottom of the screen: a drag that starts on the strip
        // iOS keeps for its Home gesture may go to iOS and not to the slider.
        let screen = app.windows.firstMatch.frame
        for _ in 0..<3 {
            if slider.frame.maxY <= screen.maxY - 100 { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)),
                withVelocity: .slow, thenHoldForDuration: 0.3
            )
        }
        XCTAssertLessThanOrEqual(slider.frame.maxY, screen.maxY - 100, "the slider is still at the bottom of the screen")
        slider.adjust(toNormalizedSliderPosition: 0.8)
        XCTAssertTrue(waitFor { self.number(nutella) > 250 && self.number(ice) < 200 }, "the slider moved nothing: \(value(ice)), \(value(nutella))")
        XCTAssertGreaterThan(slider.normalizedSliderPosition, 0.6, "the thumb did not stay where it was put")

        // Fewer calories, then a weight typed: that food is held, and the other fills what is left.
        let calories = app.textFields["use-up-calories"]
        reach(calories, app)
        calories.tap()
        calories.typeText("500")
        XCTAssertTrue(waitFor { self.value(calories) == "500" }, "Calories to use holds \(value(calories))")
        putTheKeyboardAway(app)
        reach(nutella, app)
        nutella.tap()
        nutella.typeText("50")
        XCTAssertTrue(waitFor { self.value(nutella) == "50" && self.value(ice) == "115" }, "typed: \(value(ice)), \(value(nutella))")
        XCTAssertEqual(keepWords(app), [false, true], "the weight typed is not kept, or the other is")
        // More than fits is left as typed until the cursor leaves the field.
        nutella.typeText("00")
        XCTAssertTrue(waitFor { self.value(nutella) == "5000" }, "the field was changed while it was typed in: \(value(nutella))")
        putTheKeyboardAway(app)
        XCTAssertTrue(waitFor { self.value(nutella) == "92" }, "left, the weight was not cut to what fits: \(value(nutella))")
        nutella.tap()
        typeAndWait("50", into: nutella)
        putTheKeyboardAway(app)
        expectGrams(app, "115", "50")

        let keepIce = app.buttons["use-up-keep-0"]
        reach(keepIce, app)
        XCTAssertEqual(keepIce.label, "Keep Cherry ice cream at this weight")
        keepIce.tap()
        XCTAssertTrue(waitFor { self.keepWords(app) == [true, true] }, "Keep did not hold the ice cream")
        snap("use-up-two-foods-kept", after: 1)
        expectGrams(app, "115", "50")

        // Refused, then saved, at dinner.
        tap(app.buttons["Dinner"], app)
        let add = app.buttons["Add it to today"]
        tap(add, app)
        let error = app.staticTexts["use-up-error"]
        let refused = error.waitForExistence(timeout: 10)
        snap("use-up-refused", after: 1)
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertTrue(waitFor { error.isHittable }, "the refusal is out of sight")
        expectGrams(app, "115", "50")
        tap(add, app)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "added, the screen did not close to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        let post = try XCTUnwrap(server.requests("POST", "/api/meals").last)
        let expected = try json(#"{"day":"\#(today)","source":"manual","slot":"dinner","title":"Cherry ice cream with Nutella","note":"","lookup_id":6,"items":[{"name":"Cherry ice cream","portion":"115 g","grams":115,"calories":230,"protein_g":4,"carbs_g":27.6,"fat_g":12.7},{"name":"Nutella","portion":"50 g","grams":50,"calories":270,"protein_g":3,"carbs_g":29,"fat_g":15.5}]}"#)
        XCTAssertEqual(body(post) as NSDictionary, expected, post.bodyText)
        XCTAssertEqual(body(server.requests("POST", "/api/foods/lookup").first) as NSDictionary, ["food": "cherry ice cream with nutella"])
        _ = sent(server)
    }

    /// Recent lookups, on an account with no AI use left: the search; a food that is not one, and the
    /// server's cap, each said; a lookup used again with no AI, then asked again; and one removed.
    @MainActor
    func testRecentLookups() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        try answerTheAccount(server, today, me: "me-seat-none-left.json")
        server.answer("GET", "/api/foods/lookups", try .fixture("lookups-six.json", scenario: answers))
        server.answer(
            "POST", "/api/foods/lookup",
            try .fixture("lookup-not-a-food.json", scenario: answers), try .fixture("lookup-over-cap.json", scenario: answers)
        )
        server.answer("POST", "/api/foods/lookups/6/use", try .fixture("lookup-used.json", scenario: answers))
        server.answer("POST", "/api/foods/lookups/6/ask", try .fixture("lookup-asked-again.json", scenario: answers))
        server.answer("DELETE", "/api/foods/lookups/6", try .fixture("lookup-removed.json", scenario: answers))
        let app = launchApp(server, token: token)
        openTheScreen(app)

        let search = app.textFields["lookups-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10), "six lookups were not given a search")
        XCTAssertTrue(app.staticTexts["use-up-ai"].label.hasSuffix(" A food you looked up before still needs no AI."), app.staticTexts["use-up-ai"].label)
        XCTAssertTrue(app.staticTexts["lookup-used-6"].label.hasPrefix("Used "), app.staticTexts["lookup-used-6"].label)
        snap("use-up-lookups", after: 1)

        // Not a food, then the cap: each said, with nothing on the screen changed.
        let food = app.textFields["use-up-food"]
        reach(food, app)
        food.tap()
        food.typeText("granite")
        XCTAssertTrue(waitFor { self.value(food) == "granite" })
        putTheKeyboardAway(app)
        let error = app.staticTexts["use-up-error"]
        tap(app.buttons["Look it up with AI"], app)
        XCTAssertTrue(waitFor { error.exists && error.label == "Granite is a rock, not a food." }, "not a food was not said")
        snap("use-up-not-a-food", after: 1)
        XCTAssertFalse(app.buttons["Add it to today"].exists)
        tap(app.buttons["Look it up with AI"], app)
        XCTAssertTrue(
            waitFor { error.exists && error.label == "You have used all 1 AI estimates for today. Enter the calories from the label." },
            "the cap was not said"
        )

        // The search, then the lookup found, used: no AI, and the food is brought into view.
        reach(search, app)
        search.tap()
        typeAndWait("ICE nut", into: search)
        XCTAssertTrue(waitFor { !app.buttons["lookup-use-5"].exists }, "a lookup that does not match is still shown")
        putTheKeyboardAway(app)
        tap(app.buttons["lookup-use-6"], app)
        let reused = app.staticTexts["use-up-reused"]
        let used = reused.waitForExistence(timeout: 10)
        snap("use-up-reused", after: 1.5)
        XCTAssertTrue(used, "the saved lookup was not said to be one")
        XCTAssertEqual(reused.label, "From your recent lookup “cherry ice cream with nutella”, so no AI was used.")
        XCTAssertTrue(waitFor { reused.isHittable }, "the food was not brought into view")
        XCTAssertFalse(error.exists, "the last refusal stayed")
        XCTAssertEqual(value(food), "cherry ice cream with nutella")

        tap(app.buttons["Ask the AI again"], app)
        XCTAssertTrue(waitFor { !reused.exists && app.textFields["use-up-grams-0"].exists }, "asked again, the food is still from the saved lookup")

        // Too few calories to use, and Add pressed with the cursor still in a weight: the weight is cut as
        // the cursor leaves it, and why nothing is added stays said.
        let calories = app.textFields["use-up-calories"]
        tap(calories, app)
        typeAndWait("1", into: calories)
        putTheKeyboardAway(app)
        let weight = app.textFields["use-up-grams-1"]
        tap(weight, app)
        typeAndWait("50", into: weight)
        let add = app.buttons["Add it to today"]
        reach(add, app)
        XCTAssertTrue(waitForFocus(weight), "the cursor left the weight before Add")
        add.tap()
        XCTAssertTrue(waitForFocus(calories), "the cursor did not go to the calories to use")
        pause(1)
        XCTAssertTrue(
            app.staticTexts["That is too few calories to use: it comes to less than 1 g."].exists,
            "why nothing is added was taken away"
        )
        typeAndWait("500", into: calories)
        putTheKeyboardAway(app)

        // Both weights 0: Add says why under the foods, and sends nothing.
        for id in ["use-up-grams-0", "use-up-grams-1"] {
            let grams = app.textFields[id]
            tap(grams, app)
            typeAndWait("0", into: grams)
            putTheKeyboardAway(app)
        }
        tap(app.buttons["Add it to today"], app)
        XCTAssertTrue(app.staticTexts["The grams must be more than 0."].waitForExistence(timeout: 5), "why nothing is added was not said")
        XCTAssertTrue(server.requests("POST", "/api/meals").isEmpty, "a meal of nothing was sent")
        putTheKeyboardAway(app)

        // Removed: gone from the list, the food kept. The list is short enough to need no search.
        tap(app.buttons["lookup-remove-6"], app)
        XCTAssertTrue(waitFor { !app.buttons["lookup-use-6"].exists && !search.exists }, "the lookup was not removed")
        XCTAssertTrue(app.textFields["use-up-grams-0"].exists, "removing the lookup took the food")
        _ = sent(server)
    }

    /// A food from its label, typed in; the camera's screen and back, the food as it was; a store's own
    /// barcode, whose label screen offers to name the food instead; then a product scanned, which fills the
    /// screen with its credit and is saved with no lookup.
    @MainActor
    func testALabelAndABarcode() throws {
        let server = try startServer(answers, "barcode-answers")
        let today = TodayTests.day(0)
        try answerTheAccount(server, today)
        server.answer("GET", "/api/foods/lookups", try .fixture("lookups-five.json", scenario: answers))
        server.answer("POST", "/api/foods/lookups/2/use", try .fixture("lookup-gone.json", scenario: answers))
        server.answer("POST", "/api/meals", try .fixture("meal-saved.json", scenario: answers))
        let app = launchApp(server, token: token)
        openTheScreen(app)

        // A lookup removed on another phone: said, and it leaves the list.
        tap(app.buttons["lookup-use-2"], app)
        let error = app.staticTexts["use-up-error"]
        XCTAssertTrue(waitFor { error.exists && error.label == "That lookup is no longer saved." }, "a lookup that is gone was not said")
        XCTAssertFalse(app.buttons["lookup-use-2"].exists, "a lookup that is gone is still listed")

        let food = app.textFields["use-up-food"]
        reach(food, app)
        food.tap()
        typeAndWait("Crackers", into: food)
        putTheKeyboardAway(app)
        tap(app.buttons["I have the label, so I will enter its calories"], app)
        let amount = app.staticTexts["use-up-amount"]
        XCTAssertTrue(waitFor { amount.exists && amount.label == "Enter the calories and the grams they are in." }, "the label's numbers were not asked for")
        XCTAssertFalse(error.exists, "the last refusal stayed")
        let add = app.buttons["Add it to today"]
        tap(add, app)
        let kcal = app.textFields["use-up-kcal"]
        XCTAssertTrue(waitForFocus(kcal), "Add with no calories did not put the cursor there")
        XCTAssertTrue(app.staticTexts["Type the calories."].waitForExistence(timeout: 5), "what is missing was not said")
        snap("use-up-empty-calories", after: 1)
        typeAndWait("190", into: kcal)
        let inGrams = app.textFields["use-up-in-grams"]
        inGrams.tap()
        inGrams.typeText("32")
        XCTAssertTrue(waitFor { amount.label == "336 g of Crackers" }, "190 kcal in 32 g: \(amount.label)")
        XCTAssertEqual(app.staticTexts["use-up-detail"].label, "That is 1,995 kcal, about 11.9 oz.")
        putTheKeyboardAway(app)
        snap("use-up-label", after: 1)

        // The camera's screen and Back: as it was.
        openTheCamera(app)
        app.navigationBars["Scan a barcode"].buttons.firstMatch.tap()
        XCTAssertTrue(waitFor { amount.exists && amount.label == "336 g of Crackers" }, "Back from the camera lost the food")

        // A store's own number: the label screen, whose way out is this screen.
        openTheCamera(app)
        lookUp("2012345001237", app)
        let instead = app.buttons["No label? Name the food instead"]
        XCTAssertTrue(instead.waitForExistence(timeout: 10), "the label screen does not offer to name the food")
        XCTAssertFalse(app.buttons["No label? Estimate it from a photo instead"].exists)
        reach(instead, app)
        snap("use-up-no-label", after: 1)
        instead.tap()
        XCTAssertTrue(waitFor { amount.exists && amount.label == "336 g of Crackers" }, "No label? was not the way back")

        // A product: its numbers in this screen, not the amount screen.
        openTheCamera(app)
        lookUp("051500255162", app)
        let filled = waitFor(timeout: 15) { amount.exists && amount.label == "340 g of Creamy Peanut Butter" }
        reach(amount, app)
        snap("use-up-product", after: 1)
        XCTAssertTrue(filled, "the product did not fill the screen: \(amount.exists ? amount.label : "no amount")")
        XCTAssertEqual(
            app.staticTexts["use-up-detail"].label,
            "That is 1,999 kcal, about 12 oz, or 21.3 tbsp at 16 g each. Protein 74.8 g, carbs 74.8 g, fat 170 g."
        )
        XCTAssertEqual(app.staticTexts["use-up-notes"].label, "Numbers per 100 g from Open Food Facts.")
        XCTAssertEqual(value(food), "Creamy Peanut Butter")
        tap(app.buttons["Snacks"], app)
        tap(add, app)
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "added, the screen did not close to Today")
        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let expected = try json(#"{"day":"\#(today)","source":"manual","slot":"snack","title":"Creamy Peanut Butter","note":"","items":[{"name":"Creamy Peanut Butter","portion":"340 g","grams":340,"calories":1999,"protein_g":74.8,"carbs_g":74.8,"fat_g":170}]}"#)
        XCTAssertEqual(body(post) as NSDictionary, expected, post.bodyText)
        _ = sent(server)
    }

    /// Another person's label fills the screen, and can be reported from it.
    @MainActor
    func testReportingAnotherPersonsLabel() throws {
        let server = try startServer(answers, "barcode-answers")
        try answerTheAccount(server, TodayTests.day(0))
        server.answer("GET", "/api/foods/lookups", try .fixture("lookups-none.json", scenario: answers))
        let app = launchApp(server, token: token)
        openTheScreen(app)
        openTheCamera(app)
        lookUp("5901234123457", app)
        let notes = app.staticTexts["use-up-notes"]
        XCTAssertTrue(
            waitFor(timeout: 15) { notes.exists && notes.label == "Numbers per 100 g from a label another person photographed." },
            "the label did not fill the screen"
        )
        let report = app.buttons["Report these numbers"]
        reach(report, app)
        snap("use-up-others-label", after: 1)
        tap(report, app)
        XCTAssertTrue(app.staticTexts["You reported these numbers. We will look at them."].waitForExistence(timeout: 10), "the report was not said to be made")
        XCTAssertFalse(report.exists, "a label reported is offered again")
        let request = try XCTUnwrap(server.requests("POST", "/api/foods/barcode/5901234123457/report").first)
        XCTAssertEqual(body(request) as NSDictionary, ["label_id": 7] as NSDictionary)
    }

    // MARK: Helpers

    @MainActor
    private func answerTheAccount(_ server: StubServer, _ today: String, me: String = "me-monthly.json") throws {
        server.answer("GET", "/api/me", try .fixture(me, scenario: "log-answers"))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "log-answers"))
    }

    @MainActor
    private func openTheScreen(_ app: XCUIApplication) {
        let button = app.buttons["Use up the 2,000 left"]
        XCTAssertTrue(button.waitForExistence(timeout: 30), "Today does not offer the calories left")
        reach(button, app)
        button.tap()
        XCTAssertTrue(app.navigationBars["Use up what's left"].waitForExistence(timeout: 10), "the screen did not open")
    }

    @MainActor
    private func openTheCamera(_ app: XCUIApplication) {
        tap(app.buttons["Scan a barcode"], app)
        XCTAssertTrue(app.navigationBars["Scan a barcode"].waitForExistence(timeout: 10), "the camera's screen did not open")
    }

    @MainActor
    private func lookUp(_ code: String, _ app: XCUIApplication) {
        let field = app.textFields["scan-typed"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText(code)
        XCTAssertTrue(waitFor { self.value(field) == code }, "the number holds \(value(field))")
        putTheKeyboardAway(app)
        tap(app.buttons["Look it up"], app)
    }

    /// Scrolls to `element` and taps it, clear of the navigation bar too: the screen scrolls its answer to
    /// the top, and a tap on a button under the bar lands on the bar, though `isHittable` says yes.
    @MainActor
    private func tap(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        reach(element, app, file: file, line: line)
        let bar = app.navigationBars.firstMatch
        for _ in 0..<5 {
            if !bar.exists || element.frame.minY >= bar.frame.maxY { break }
            app.swipeDown()
        }
        element.tap()
    }

    /// The keyboard's Done, when the keyboard is up.
    @MainActor
    private func putTheKeyboardAway(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    @MainActor
    private func value(_ field: XCUIElement) -> String { field.exists ? (field.value as? String) ?? "" : "" }

    @MainActor
    private func number(_ field: XCUIElement) -> Double { Double(value(field)) ?? -1 }

    @MainActor
    private func expectGrams(_ app: XCUIApplication, _ first: String, _ second: String, file: StaticString = #filePath, line: UInt = #line) {
        let fields = [app.textFields["use-up-grams-0"], app.textFields["use-up-grams-1"]]
        XCTAssertTrue(
            waitFor(timeout: 5) { fields.map { self.value($0) } == [first, second] },
            "the grams are \(fields.map { value($0) }), not \([first, second])", file: file, line: line
        )
    }

    /// Whether each of the two foods is kept.
    @MainActor
    private func keepWords(_ app: XCUIApplication) -> [Bool] {
        [app.buttons["use-up-keep-0"].isSelected, app.buttons["use-up-keep-1"].isSelected]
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
}
