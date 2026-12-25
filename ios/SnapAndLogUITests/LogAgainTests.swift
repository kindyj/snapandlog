import XCTest

/// Logging a past meal again (AgainListView, AgainAmountView, and the editor's "Log this again in a
/// different amount"), on the real server's answers kept in Fixtures/again-answers (docs/ios.md, "Log a
/// meal again"). The account, an empty day and the photo come from Fixtures/log-answers. Each test sets
/// the day in code, as Today asks for the phone's own date (`TodayTests.day`); a meal logged again goes on
/// that day.
final class LogAgainTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let again = "again-answers"
    private let log = "log-answers"
    /// The stir fry's photo, and the copy of it the server makes for the meal logged again.
    private let stirFryPhoto = "/api/meals/2/thumb?v=0Yv7Ab6ohFYKd4A-"
    private let againPhoto = "/api/meals/4/thumb?v=0Yv7Ab6ohFYKd4A-"
    private let photoFile = "GET api_meals_1_thumb@v=0Yv7Ab6ohFYKd4A-.json"

    /// From the Log screen's Again: the list of three meals, with no search; the oatmeal, which has no
    /// weight, at a share of last time, then with no amount; Back to the list; the stir fry, which has
    /// one, at a new weight, saved at dinner with its photo copied; then Today.
    @MainActor
    func testLoggingAMealAgainInADifferentAmount() throws {
        let server = try startServer(again, log)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log))
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-empty.json", scenario: log), try .fixture("day-after-again.json", scenario: again)
        )
        server.answer("GET", "/api/meals/recent", try .fixture("recent-few.json", scenario: again))
        server.answer("POST", "/api/meals", try .fixture("meal-saved-again.json", scenario: again))
        server.answer("GET", stirFryPhoto, try .fixture(photoFile, scenario: log))
        server.answer("GET", againPhoto, try .fixture(photoFile, scenario: log))
        let app = launchApp(server, token: token)

        openTheList(app)
        let stirFry = app.buttons["again-meal-2"]
        let listed = stirFry.waitForExistence(timeout: 10)
        snap("again-list", after: 1)
        XCTAssertTrue(listed, "the list was not shown")
        XCTAssertTrue(app.navigationBars["Log a meal again"].exists)
        XCTAssertTrue(text(app, "Pick a meal you saved before. You can change how much of it you had.").exists)
        XCTAssertTrue(app.buttons["again-meal-3"].exists)
        XCTAssertTrue(app.buttons["again-meal-1"].exists)
        XCTAssertFalse(app.textFields["again-search"].exists, "three meals were given a search")
        XCTAssertTrue(stirFry.label.contains("Chicken stir fry"), stirFry.label)
        XCTAssertTrue(stirFry.label.contains("Chicken breast, Broccoli, White rice, cooked"), stirFry.label)
        XCTAssertTrue(stirFry.label.contains("484"), stirFry.label)

        // The oatmeal: no food in it has a weight, so the amount is a share of last time, starting at 1.
        app.buttons["again-meal-3"].tap()
        let field = app.textFields["again-amount"]
        let opened = field.waitForExistence(timeout: 10)
        snap("again-amount-share", after: 1)
        XCTAssertTrue(opened, "the amount screen did not open")
        XCTAssertTrue(app.navigationBars["Log it again"].exists)
        XCTAssertEqual(field.value as? String, "1")
        XCTAssertTrue(text(app, "Last time it came to 230 kcal. Not every food in it has a weight saved, so say how much you had compared with then.").exists)
        // The name above the field is hidden from VoiceOver, which reads the field's own label.
        XCTAssertEqual(field.label, "How much this time (1 is the same amount, 0.5 is half, 2 is double)")
        XCTAssertEqual(app.staticTexts["again-kcal"].label, "230 kcal")
        XCTAssertTrue(app.buttons["Add it to today"].exists)
        XCTAssertTrue(app.buttons["Change the foods first"].exists)

        // Tapped, the field selects its "1", so what is typed replaces it.
        field.tap()
        field.typeText("0.5")
        XCTAssertTrue(waitFor { app.staticTexts["again-kcal"].label == "115 kcal" }, "at 0.5: \(app.staticTexts["again-kcal"].label)")
        XCTAssertEqual(app.staticTexts["again-detail"].label, "Protein 3.1 g, carbs 22.8 g, fat 1.8 g.")
        XCTAssertTrue(row(app, "Oatmeal, cooked · 0.5 × 1 cup").exists, "the oatmeal is not shown at half a cup")
        XCTAssertTrue(row(app, "Honey · 0.5 × 1 tbsp").exists, "the honey is not shown at half a tablespoon")

        // Emptied, there is nothing to add: Add sends nothing and says so under the field.
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3))
        XCTAssertTrue(waitFor { app.staticTexts["again-kcal"].label == "Enter how much you had." }, "an empty field still has calories")
        XCTAssertFalse(app.staticTexts["again-detail"].exists)
        putTheKeyboardAway(app)
        snap("again-amount-empty", after: 1)
        let add = app.buttons["Add it to today"]
        reach(add, app)
        add.tap()
        let missing = app.staticTexts["Type how much you had."]
        assertSaidInSight(missing, app)
        snap("again-amount-missing", after: 1)
        XCTAssertTrue(server.requests("POST", "/api/meals").isEmpty, "Add sent a meal with no amount")
        XCTAssertTrue(waitForFocus(field), "Add did not put the cursor in the amount")
        app.typeText("2")
        XCTAssertTrue(waitFor { !missing.exists }, "still said of an amount that is typed")

        // Back to the list, as it was.
        putTheKeyboardAway(app)
        app.navigationBars["Log it again"].buttons.firstMatch.tap()
        XCTAssertTrue(stirFry.waitForExistence(timeout: 10), "Back from the amount screen was not the list")

        // The stir fry: every food has a weight, so the amount is its weight, 399 g last time.
        stirFry.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertTrue(waitFor { field.value as? String == "399" }, "the field holds \(String(describing: field.value))")
        snap("again-amount-weighed", after: 1)
        XCTAssertTrue(text(app, "Last time it weighed 399 g and came to 484 kcal.").exists)
        XCTAssertEqual(field.label, "What it weighs this time, in grams")
        XCTAssertEqual(app.staticTexts["again-kcal"].label, "484 kcal")
        XCTAssertEqual(app.staticTexts["again-detail"].label, "Protein 53.3 g, carbs 50.5 g, fat 6.1 g.")
        XCTAssertTrue(row(app, "Chicken breast · 150 g").exists, "at the same weight the portions are not kept")

        field.tap()
        field.typeText("300")
        XCTAssertTrue(waitFor { app.staticTexts["again-kcal"].label == "363 kcal" }, "at 300 g: \(app.staticTexts["again-kcal"].label)")
        XCTAssertEqual(app.staticTexts["again-detail"].label, "Protein 40.1 g, carbs 38 g, fat 4.6 g.")
        XCTAssertTrue(row(app, "Chicken breast · 113 g").exists, "the chicken is not shown at its new weight")
        XCTAssertTrue(row(app, "White rice, cooked · 119 g").exists, "the rice is not shown at its new weight")
        putTheKeyboardAway(app)
        snap("again-amount-300", after: 1)

        let dinner = app.buttons["Dinner"]
        reach(dinner, app)
        dinner.tap()
        XCTAssertTrue(dinner.isSelected, "Dinner was not pressed")
        reach(add, app)
        add.tap()
        let back = app.buttons["meal-4"].waitForExistence(timeout: 10)
        snap("again-saved-today", after: 1)
        XCTAssertTrue(back, "added, the screen did not close back to Today with the meal on it")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        // The page's body for this meal at 300 g, on today: the photo copied from the stir fry, none sent.
        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let expected = try json(#"{"day":"\#(today)","items":[{"calories":186,"carbs_g":0,"fat_g":4.1,"grams":112.8,"name":"Chicken breast","portion":"113 g","protein_g":35},{"calories":23,"carbs_g":4.5,"fat_g":0.2,"grams":68.4,"name":"Broccoli","portion":"68 g","protein_g":1.9},{"calories":154,"carbs_g":33.5,"fat_g":0.3,"grams":118.8,"name":"White rice, cooked","portion":"119 g","protein_g":3.2}],"note":"","slot":"dinner","source":"manual","thumb_from":2,"title":"Chicken stir fry"}"#)
        XCTAssertEqual(body(post) as NSDictionary, expected, post.bodyText)
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/meals/recent 200", "GET \(stirFryPhoto) 200",
            "POST /api/meals 201", "GET /api/days/\(today) 200", "GET \(againPhoto) 200",
        ])
    }

    /// A hundred meals and more on the server: the search. A word in none of them says "Looking…" while
    /// the server is asked, then shows what it found; Back from a meal finds the search as it was left;
    /// and a search that fails says so.
    @MainActor
    func testSearchingEveryMeal() throws {
        let server = try startServer(again, log)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: log))
        server.answer("GET", "/api/meals/recent", try .fixture("recent-many.json", scenario: again))
        server.answer("GET", "/api/meals/recent?q=stew", try .fixture("search-stew.json", scenario: again).delayed(by: 3))
        // A refusal stands in for any failure: the page says the same for each.
        server.answer("GET", "/api/meals/recent?q=pie", try .fixture("search-refused.json", scenario: again))
        let app = launchApp(server, token: token)

        openTheList(app)
        let search = app.textFields["again-search"]
        let offered = search.waitForExistence(timeout: 10)
        snap("again-list-many", after: 1)
        XCTAssertTrue(offered, "a hundred meals were not given a search")
        XCTAssertTrue(app.buttons["again-meal-8"].exists, "the newest meal is not shown")
        XCTAssertEqual(search.label, "Find a meal")

        search.tap()
        search.typeText("stew")
        let empty = app.staticTexts["again-empty"]
        XCTAssertTrue(waitFor { empty.exists && empty.label == "Looking…" }, "no meal in the list matches, and \"Looking…\" was not said")
        snap("again-search-looking", after: 0.5)
        let stew = app.buttons["again-meal-5"]
        let found = stew.waitForExistence(timeout: 10)
        snap("again-search-found", after: 1)
        XCTAssertTrue(found, "the meal the server found was not shown")
        XCTAssertTrue(stew.label.contains("Beef stew"), stew.label)
        XCTAssertFalse(app.buttons["again-meal-8"].exists, "a meal that does not match is still shown")

        // Picked and Back: the search is as it was.
        putTheKeyboardAway(app)
        stew.tap()
        let field = app.textFields["again-amount"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the amount screen did not open")
        XCTAssertEqual(field.value as? String, "161")
        XCTAssertTrue(text(app, "Last time it weighed 161 g and came to 275 kcal.").exists)
        app.navigationBars["Log it again"].buttons.firstMatch.tap()
        XCTAssertTrue(stew.waitForExistence(timeout: 10), "Back from the amount screen was not the search")
        XCTAssertEqual(search.value as? String, "stew")

        // A search that fails.
        search.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        search.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4) + "pie")
        let failed = waitFor { empty.exists && empty.label == "Could not search. Try again." }
        snap("again-search-failed", after: 0.5)
        XCTAssertTrue(failed, "a failed search was not said: \(empty.exists ? empty.label : "nothing")")

        // However fast the typing, every search asked for is a start of what was typed, and the last of
        // each is asked.
        let asked = server.requests("GET", "/api/meals/recent").compactMap(\.query)
        let typed = ["s", "st", "ste", "stew", "p", "pi", "pie"].map { "q=\($0)" }
        XCTAssertTrue(asked.allSatisfy(typed.contains), "\(asked)")
        XCTAssertTrue(asked.contains("q=stew") && asked.last == "q=pie", "\(asked)")
        let all = sent(server)
        XCTAssertEqual(Array(all.prefix(3)), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/meals/recent 200"])
        XCTAssertTrue(all.contains("GET /api/meals/recent?q=stew 200"), "\(all)")
        XCTAssertEqual(all.last, "GET /api/meals/recent?q=pie 400")
    }

    /// From a saved meal in the editor: "Log this again in a different amount" opens the amount screen on
    /// its foods, in the editor's place; a refusal is said in the server's words; "Change the foods first"
    /// opens a new meal of those foods, whose Back is Today.
    @MainActor
    func testFromTheEditorARefusalThenChangeTheFoods() throws {
        let server = try startServer(again, log)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: log))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-stir-fry.json", scenario: again))
        server.answer("GET", stirFryPhoto, try .fixture(photoFile, scenario: log))
        server.answer("POST", "/api/meals", try .fixture("not-theirs.json", scenario: again))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 30))
        app.buttons["meal-2"].tap()
        XCTAssertTrue(app.textFields["meal-title"].waitForExistence(timeout: 10), "the editor did not open")
        let logAgain = app.buttons["Log this again in a different amount"]
        scrollAboveTheTotals(logAgain, app)
        snap("again-editor-button", after: 1)
        logAgain.tap()

        let field = app.textFields["again-amount"]
        let opened = field.waitForExistence(timeout: 10)
        snap("again-from-editor", after: 1)
        XCTAssertTrue(opened, "the amount screen did not open")
        XCTAssertEqual(field.value as? String, "399")
        XCTAssertTrue(text(app, "Last time it weighed 399 g and came to 484 kcal.").exists)

        field.tap()
        field.typeText("200")
        XCTAssertTrue(waitFor { app.staticTexts["again-kcal"].label == "243 kcal" }, "at 200 g: \(app.staticTexts["again-kcal"].label)")
        putTheKeyboardAway(app)
        let add = app.buttons["Add it to today"]
        reach(add, app)
        add.tap()
        let refused = text(app, "Meal not found.").waitForExistence(timeout: 10)
        snap("again-refused", after: 1)
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertTrue(app.navigationBars["Log it again"].exists, "a refusal left the amount screen")
        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let sentBody = body(post)
        XCTAssertEqual(sentBody["thumb_from"] as? Int, 2)
        XCTAssertNil(sentBody["thumb"], "a photo was sent as well as copied")
        XCTAssertEqual(sentBody["day"] as? String, today, "not the day Today showed")
        XCTAssertEqual(sentBody["source"] as? String, "manual")

        let change = app.buttons["Change the foods first"]
        reach(change, app)
        change.tap()
        let title = app.textFields["meal-title"]
        let editing = title.waitForExistence(timeout: 10)
        snap("again-change-foods", after: 1)
        XCTAssertTrue(editing, "the editor did not open")
        XCTAssertTrue(app.navigationBars["New meal"].exists, "not a new meal")
        XCTAssertEqual(title.value as? String, "Chicken stir fry")
        XCTAssertFalse(app.buttons["Log this again in a different amount"].exists, "a new meal offers to log it again")

        // Back from the editor is Today, which loads the day again.
        app.navigationBars["New meal"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10), "Back from the editor was not Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET \(stirFryPhoto) 200", "POST /api/meals 404",
            "GET /api/days/\(today) 200",
        ])
    }

    // MARK: Helpers

    /// From Today, "Log a food", then its Again.
    @MainActor
    private func openTheList(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let again = app.buttons["Again: log a past meal again"]
        reach(again, app)
        again.tap()
        XCTAssertTrue(app.navigationBars["Log a meal again"].waitForExistence(timeout: 10), "Again did not open the list")
    }

    /// A food at the amount, by the start of its line ("Chicken breast · 113 g"), its calories after.
    @MainActor
    private func row(_ app: XCUIApplication, _ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    /// The keyboard's Done, when the keyboard is up.
    @MainActor
    private func putTheKeyboardAway(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    /// Scrolls the editor until `element` is wholly above the totals pinned at the foot, where a tap would
    /// land on them. The button under the foods is the last thing on the page, so it can only come as
    /// far up as the page's own padding above the totals.
    @MainActor
    private func scrollAboveTheTotals(_ element: XCUIElement, _ app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is not there")
        let totals = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", " kcal · P ")).firstMatch
        XCTAssertTrue(totals.waitForExistence(timeout: 5), "the editor shows no totals")
        for _ in 0..<8 {
            if element.isHittable && element.frame.maxY < totals.frame.minY { break }
            app.swipeUp()
        }
        XCTAssertLessThan(element.frame.maxY, totals.frame.minY, "\(element) is still under the totals")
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
