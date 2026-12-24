import XCTest

/// The amount screen's extras (#31, C4; docs/ios.md, "How much you ate"): the AI asked for the serving of a
/// product with none, and "Fix the numbers", opened by "Type the serving size" and by "These numbers are
/// wrong" (LabelTests has "Photograph the label"). The server's answers are in Fixtures/product-answers, then Fixtures/barcode-answers for the
/// lookups; the account and the day come from Fixtures/log-answers, as in BarcodeTests. The expected words,
/// numbers and bodies are the page's own for the same steps (`EditPage` in the core package's tests).
final class ProductExtrasTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "product-answers"

    /// The oats have no serving: the screen says the AI is being asked, with "Type the serving size" under
    /// the line; the guess comes and the amount starts at one serving of it. "Type the serving size" opens
    /// the form filled from the product, with no serving (a guess is not one); the serving typed is saved
    /// behind the busy screen, with no way out of the form meanwhile, and the screen then counts in it.
    @MainActor
    func testTheAIsGuessThenTypeTheServingSize() throws {
        let server = try startServer(answers, "barcode-answers")
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        // Each out until the test has looked at the screen meanwhile.
        let guessing = StubHold()
        let keeping = StubHold()
        server.answer(
            "POST", "/api/foods/barcode/0044000001247/serving-guess",
            try .fixture("POST api_foods_barcode_0044000001247_serving-guess.json", scenario: answers).held(by: guessing)
        )
        server.answer(
            "PUT", "/api/foods/barcode/0044000001247",
            try .fixture("PUT api_foods_barcode_0044000001247.json", scenario: answers).held(by: keeping)
        )
        let app = launchApp(server, token: token)

        openTheScanScreen(app)
        lookUp("0044000001247", app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the product was not shown")
        let line = app.staticTexts["amount-serving"]
        let asking = waitFor { line.exists && line.label == "No serving size is known for this product. Asking the AI for the usual one…" }
        snap("product-asking", after: 1)
        XCTAssertTrue(asking, "the AI being asked was not said")
        XCTAssertTrue(app.buttons["Type the serving size"].exists, "no Type the serving size while the AI was asked")
        XCTAssertEqual(app.staticTexts["amount-kcal"].label, "Enter how much you ate.")
        guessing.release()

        let guess = "This serving size is the AI's guess, not what is printed: 1/2 cup (40g). Check it against the package, or give the real one."
        let guessed = waitFor(timeout: 15) { line.label == guess }
        snap("product-guess", after: 1)
        XCTAssertTrue(guessed, "the guess was not said")
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 40 g", kcal: "150 kcal", detail: "40 g. Protein 5 g, carbs 27 g, fat 2.5 g.")

        let typeTheServing = app.buttons["Type the serving size"]
        reach(typeTheServing, app)
        typeTheServing.tap()
        let form = app.navigationBars["Fix the numbers"].waitForExistence(timeout: 10)
        snap("product-fix-serving", after: 1)
        XCTAssertTrue(form, "Type the serving size did not open the form")
        expectForm(app, [
            ("fix-name", "Rolled Oats"), ("fix-brand", "Bob's Red Mill"), ("fix-kcal", "375"), ("fix-protein", "12.5"),
            ("fix-carbs", "67.5"), ("fix-fat", "6.3"), ("fix-serving", ""), ("fix-printed", ""),
        ])
        XCTAssertTrue(app.staticTexts["In 100 g:"].exists)

        app.textFields["fix-serving"].tap()
        typeAndWait("40", into: app.textFields["fix-serving"])
        app.textFields["fix-printed"].tap()
        typeAndWait("1/2 cup (40g)", into: app.textFields["fix-printed"])
        putTheKeyboardAway(app)
        tapInTheForm(app.buttons["Save my numbers"], app)
        let saving = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving")).firstMatch.waitForExistence(timeout: 10)
        snap("product-fix-saving")
        XCTAssertTrue(saving, "the busy screen was not shown")
        XCTAssertTrue(waitFor { !app.navigationBars["Fix the numbers"].buttons["Back"].exists }, "Back could be pressed while saving")
        keeping.release()

        XCTAssertTrue(waitFor(timeout: 15) { !app.navigationBars["Fix the numbers"].exists }, "saved, the form did not close")
        snap("product-fixed-serving", after: 1)
        for words in ["Numbers from your own correction of Open Food Facts.", "Per 100 g: 375 kcal, protein 12.5 g, carbs 67.5 g, fat 6.3 g. Serving: 1/2 cup (40g)."] {
            XCTAssertTrue(text(app, words).exists, "not shown: \(words)")
        }
        XCTAssertFalse(app.staticTexts["amount-serving"].exists, "the serving given was said to be unknown or a guess")
        XCTAssertFalse(app.buttons["Type the serving size"].exists, "Type the serving size stayed with a serving known")
        expectStep(app, amount: "1", unit: "Servings", note: "1 serving is 40 g", kcal: "150 kcal", detail: "40 g. Protein 5 g, carbs 27 g, fat 2.5 g.")

        // The page's body for these steps (`EditPage.saves`, `oatsGuess`).
        let put = server.requests("PUT", "/api/foods/barcode/0044000001247")
        XCTAssertEqual(put.count, 1)
        XCTAssertEqual(body(put.first) as NSDictionary, try json(#"{"brand":"Bob's Red Mill","carbs_100g":67.5,"fat_100g":6.3,"kcal_100g":375,"name":"Rolled Oats","protein_100g":12.5,"serving_g":40,"serving_text":"1/2 cup (40g)","source":"edit","unit":"g"}"#))
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/foods/barcode/0044000001247 200",
            "POST /api/foods/barcode/0044000001247/serving-guess 200", "PUT /api/foods/barcode/0044000001247 200",
        ])
    }

    /// Peanut butter, 2 servings, "These numbers are wrong": the form filled from the product. A swipe down
    /// closes it while nothing has been changed, and not once something has. A number field selects what it
    /// holds when tapped; Back keeps nothing typed. Calories emptied send nothing and take the cursor; 950
    /// is refused in the page's words; the server's refusal is said in the form; saved, the screen keeps the
    /// 2 servings, says what they now weigh, and counts them in the new numbers.
    @MainActor
    func testTheseNumbersAreWrong() throws {
        let server = try startServer(answers, "barcode-answers")
        let today = TodayTests.day(0)
        answerTheAccount(server, today)
        server.answer(
            "PUT", "/api/foods/barcode/0051500255162",
            try .fixture("save-too-many.json", scenario: answers), try .fixture("PUT api_foods_barcode_0051500255162.json", scenario: answers)
        )
        let app = launchApp(server, token: token)

        openTheScanScreen(app)
        lookUp("051500255162", app)
        XCTAssertTrue(app.navigationBars["Scanned food"].waitForExistence(timeout: 10), "the product was not shown")
        let amount = app.textFields["amount-field"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        amount.tap()
        amount.typeText("2")
        expectStep(app, amount: "2", unit: "Servings", note: "1 serving is 32 g", kcal: "376 kcal", detail: "64 g. Protein 14.1 g, carbs 14.1 g, fat 32 g.")
        putTheKeyboardAway(app)
        XCTAssertFalse(app.buttons["Type the serving size"].exists, "Type the serving size with a printed serving")

        let wrong = app.buttons["These numbers are wrong"]
        reach(wrong, app)
        snap("product-numbers-wrong", after: 1)
        wrong.tap()
        let form = app.navigationBars["Fix the numbers"].waitForExistence(timeout: 10)
        snap("product-fix", after: 1)
        XCTAssertTrue(form, "These numbers are wrong did not open the form")
        let filled: [(String, String)] = [
            ("fix-name", "Creamy Peanut Butter"), ("fix-brand", "Jif"), ("fix-kcal", "588"), ("fix-protein", "22"), ("fix-carbs", "22"),
            ("fix-fat", "50"), ("fix-serving", "32"), ("fix-printed", "2 tbsp (32 g)"),
        ]
        expectForm(app, filled)
        XCTAssertTrue(text(app, "Type the numbers from your package. They are saved for you alone: the next time you scan it you get these.").exists)

        // Nothing changed: a swipe down closes the form.
        swipeTheSheetDown(app)
        XCTAssertTrue(waitFor { !app.navigationBars["Fix the numbers"].exists }, "a swipe down did not close the unchanged form")
        reach(wrong, app)
        wrong.tap()
        XCTAssertTrue(app.navigationBars["Fix the numbers"].waitForExistence(timeout: 10))

        // Tapped, a number field selects what it holds, so what is typed replaces it. Once it has, a swipe
        // down closes nothing; Back keeps none of it.
        let kcal = app.textFields["fix-kcal"]
        kcal.tap()
        kcal.typeText("1")
        XCTAssertTrue(waitFor(timeout: 5) { kcal.value as? String == "1" }, "the calories did not select what they held: \(String(describing: kcal.value))")
        putTheKeyboardAway(app)
        swipeTheSheetDown(app)
        pause(2)
        snap("product-fix-held")
        XCTAssertTrue(app.navigationBars["Fix the numbers"].exists, "a swipe down threw away what was typed")
        XCTAssertEqual(kcal.value as? String, "1", "what was typed was not kept")
        app.navigationBars["Fix the numbers"].buttons["Back"].tap()
        XCTAssertTrue(waitFor { !app.navigationBars["Fix the numbers"].exists }, "Back did not close the form")
        reach(wrong, app)
        wrong.tap()
        XCTAssertTrue(app.navigationBars["Fix the numbers"].waitForExistence(timeout: 10))
        expectForm(app, filled)

        // Emptied, the calories send nothing and take the cursor.
        kcal.tap()
        kcal.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(waitFor(timeout: 5) { fieldText(kcal).isEmpty }, "the calories were not emptied")
        putTheKeyboardAway(app)
        let save = app.buttons["Save my numbers"]
        tapInTheForm(save, app)
        XCTAssertTrue(waitForFocus(kcal), "Save did not put the cursor in the empty calories")
        XCTAssertTrue(app.staticTexts["Type the calories."].waitForExistence(timeout: 5), "what is missing was not said")
        snap("product-edit-empty-calories", after: 1)
        app.typeText("950")
        XCTAssertTrue(waitFor(timeout: 5) { kcal.value as? String == "950" }, "the calories hold \(String(describing: kcal.value))")
        putTheKeyboardAway(app)
        tapInTheForm(save, app)
        let tooMany = text(app, "That is 950 calories in 100 g, more than any food has. Check the calories and the serving size.").waitForExistence(timeout: 5)
        snap("product-fix-refused", after: 1)
        XCTAssertTrue(tooMany, "950 kcal was not refused in the page's words")
        XCTAssertTrue(server.requests("PUT", "/api/foods/barcode/0051500255162").isEmpty, "numbers the page refuses were sent")

        kcal.tap()
        typeAndWait("600", into: kcal)
        let serving = app.textFields["fix-serving"]
        serving.tap()
        typeAndWait("30", into: serving)
        putTheKeyboardAway(app)
        tapInTheForm(save, app)
        let refused = text(app, "You have saved your own numbers for 2,000 products, the most an account can.").waitForExistence(timeout: 10)
        snap("product-fix-server-refused", after: 1)
        XCTAssertTrue(refused, "the server's refusal was not said")
        XCTAssertTrue(app.navigationBars["Fix the numbers"].exists, "a refusal closed the form")

        // Emptied again: the sentence takes the refusal's place, and stays though the refusal left the form.
        kcal.tap()
        replaceText(in: kcal, deleting: 3, with: "")
        putTheKeyboardAway(app)
        tapInTheForm(save, app)
        let noCalories = app.staticTexts["Type the calories."]
        XCTAssertTrue(noCalories.waitForExistence(timeout: 5), "an emptied number was not said")
        XCTAssertFalse(text(app, "You have saved your own numbers for 2,000 products, the most an account can.").exists, "the refusal before is still said")
        pause(1)
        XCTAssertTrue(noCalories.exists, "it went by itself")
        typeAndWait("600", into: kcal)
        putTheKeyboardAway(app)

        tapInTheForm(save, app)
        XCTAssertTrue(waitFor(timeout: 15) { !app.navigationBars["Fix the numbers"].exists }, "saved, the form did not close")
        let note = app.staticTexts["The serving is now 30 g, so 2 servings is 60 g."].waitForExistence(timeout: 5)
        snap("product-fixed", after: 1)
        XCTAssertTrue(note, "the new weight of the servings was not said")
        expectStep(app, amount: "2", unit: "Servings", note: "1 serving is 30 g", kcal: "360 kcal", detail: "60 g. Protein 13.2 g, carbs 13.2 g, fat 30 g.")
        for words in ["Numbers from your own correction of Open Food Facts.", "Per 100 g: 600 kcal, protein 22 g, carbs 22 g, fat 50 g. Serving: 2 tbsp (32 g)."] {
            XCTAssertTrue(text(app, words).exists, "not shown: \(words)")
        }

        // Both times, the page's body for these steps (`EditPage.saves`, `pbWrong`).
        let expected = try json(#"{"brand":"Jif","carbs_100g":22,"fat_100g":50,"kcal_100g":600,"name":"Creamy Peanut Butter","protein_100g":22,"serving_g":30,"serving_text":"2 tbsp (32 g)","source":"edit","unit":"g"}"#)
        let puts = server.requests("PUT", "/api/foods/barcode/0051500255162")
        XCTAssertEqual(puts.count, 2)
        for put in puts {
            XCTAssertEqual(body(put) as NSDictionary, expected)
        }
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/foods/barcode/051500255162 200",
            "PUT /api/foods/barcode/0051500255162 429", "PUT /api/foods/barcode/0051500255162 200",
        ])
    }

    // MARK: Helpers (as BarcodeTests has them)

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
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let typed = (field.value as? String) ?? ""
        replaceText(in: field, deleting: typed.count, with: code)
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

    /// Taps a button of the form, scrolled to with an upward swipe only: a downward one could pull the
    /// sheet closed.
    @MainActor
    private func tapInTheForm(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        for _ in 0..<5 {
            if element.isHittable { break }
            app.swipeUp()
        }
        element.tap()
    }

    /// A swipe down on the form's sheet, from its title bar to the foot of the screen.
    @MainActor
    private func swipeTheSheetDown(_ app: XCUIApplication) {
        app.navigationBars["Fix the numbers"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)), withVelocity: .fast, thenHoldForDuration: 0)
    }

    /// What a field holds: "" for an empty one, which may read as its placeholder.
    @MainActor
    private func fieldText(_ field: XCUIElement) -> String {
        let value = (field.value as? String) ?? ""
        return value == field.placeholderValue ? "" : value
    }

    /// The form's fields hold these, by identifier.
    @MainActor
    private func expectForm(_ app: XCUIApplication, _ want: [(String, String)], file: StaticString = #filePath, line: UInt = #line) {
        for (id, value) in want {
            let field = app.textFields[id]
            XCTAssertTrue(field.waitForExistence(timeout: 5), "no field \(id)", file: file, line: line)
            XCTAssertEqual(fieldText(field), value, id, file: file, line: line)
        }
    }

    /// The amount screen's unit menu. A menu is shown to the tests as a button named for its choice, which
    /// may not carry the picker's identifier.
    @MainActor
    private func unitShown(_ unit: String, _ app: XCUIApplication) -> Bool {
        let units = ["Servings", "Tbsp", "Grams", "Ounces"]
        let menu = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label IN %@", "amount-unit", units)).firstMatch
        return menu.waitForExistence(timeout: 5) && (menu.label.contains(unit) || (menu.value as? String)?.contains(unit) == true)
    }

    /// The amount screen shows this: the field's text, the unit, the line on what one of it weighs, the
    /// calories, and the grams and macros under them.
    @MainActor
    private func expectStep(
        _ app: XCUIApplication, amount: String, unit: String, note: String, kcal: String, detail: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let field = app.textFields["amount-field"]
        XCTAssertTrue(
            waitFor(timeout: 5) { field.value as? String == amount },
            "the field holds \(String(describing: field.value)), not \(amount)", file: file, line: line
        )
        XCTAssertTrue(unitShown(unit, app), "the unit shown is not \(unit)", file: file, line: line)
        XCTAssertTrue(app.staticTexts[note].exists, "not shown: \(note)", file: file, line: line)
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
}
