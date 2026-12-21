import XCTest

/// Settings' protein goal (`ProteinGoalCard`, C7 of #31) and the busy screen over the tabs while a card's
/// request is out, on the real server's answers kept in Fixtures/settings-answers (printed on 2026-12-19;
/// SettingsAnswers.swift in the core's tests has the same) and Fixtures/goal-answers.
final class ProteinGoalCardTests: ScreenshotTestCase {
    private let answers = "settings-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// An account with no goal weight: no default, said under the field. A number below the field's
    /// minimum refused in Safari's words, nothing sent; 120 saved, and Today's protein line shows it.
    /// Typed and not saved, it is gone when Settings is selected again; emptied and saved, the default
    /// is sent as null.
    @MainActor
    func testAGoalChosenThenTheDefault() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-before.json", scenario: "goal-answers"), try .fixture("day-protein-120.json", scenario: answers)
        )
        server.answer(
            "PUT", "/api/protein-goal",
            try .fixture("protein-120.json", scenario: answers), try .fixture("protein-none.json", scenario: answers)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["2,000 left of 2,000"].waitForExistence(timeout: 30), "Today did not load")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "g protein")).firstMatch.exists, "a protein line with no goal")

        app.tabBars.buttons["Settings"].tap()
        let field = app.textFields["protein-goal"]
        reach(field, app)
        pause(1)
        snap("settings-protein-none")
        XCTAssertEqual(field.label, "Daily protein goal (g)")
        XCTAssertEqual(field.placeholderValue, "None")
        let noGoal = "You have no protein goal yet. Type a number, or set a goal weight above (choose \"Worked out from my weight\") and it will be 1 g per pound of it."
        XCTAssertEqual(app.staticTexts["protein-goal-line"].label, noGoal)
        // An account outside the free AI program: the month's estimates, and nothing of the program.
        XCTAssertTrue(app.staticTexts["AI estimates this month"].exists, "no AI card")
        XCTAssertEqual(app.staticTexts["ai-use-estimates"].label, "None yet.")
        XCTAssertFalse(app.staticTexts["ai-use-allowance"].exists, "the program's lines for an account outside it")

        // Below the field's minimum: Safari's words, nothing sent. The number pad has the Done over it.
        type("5", into: field, app)
        XCTAssertTrue(app.toolbars.buttons["Done"].waitForExistence(timeout: 5), "no Done over the number pad")
        save(app)
        let words = app.staticTexts["Value must be greater than or equal to 10"]
        let refused = words.waitForExistence(timeout: 5)
        pause(1)
        snap("settings-protein-too-small")
        XCTAssertTrue(refused, "a goal below 10 was not refused")
        // Seen: no number pad brought back over the words, which sit below the field.
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(!keyboard.exists || words.frame.maxY <= keyboard.frame.minY, "the refusal is under the keyboard")
        XCTAssertTrue(server.requests("PUT", "/api/protein-goal").isEmpty, "a goal below 10 was sent")

        // 120: saved, and the card starts again from the answer, nothing said.
        type("120", into: field, app)
        save(app)
        let saved = waitFor(timeout: 15) { server.answered.contains { $0.method == "PUT" && $0.target == "/api/protein-goal" } }
        pause(1)
        snap("settings-protein-saved")
        XCTAssertTrue(saved, "the goal was not saved")
        XCTAssertEqual(field.value as? String, "120")
        XCTAssertFalse(app.staticTexts["Value must be greater than or equal to 10"].exists, "the refusal was still said")
        let put = server.requests("PUT", "/api/protein-goal").first
        XCTAssertEqual(put.map { String(decoding: $0.body, as: UTF8.self) }, #"{"protein_goal_g":120}"#)
        XCTAssertEqual(put?.header("Authorization"), "Bearer \(token)")

        // Today asks for its day again, which carries the goal.
        app.tabBars.buttons["Today"].tap()
        let line = app.staticTexts["120 g protein left of 120 g"].waitForExistence(timeout: 10)
        snap("today-protein-goal")
        XCTAssertTrue(line, "Today does not show the new protein goal")

        // Typed and not saved: gone when Settings is selected again.
        app.tabBars.buttons["Settings"].tap()
        type("130", into: field, app)
        closeKeyboard(app)
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["120 g protein left of 120 g"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(waitFor { field.exists && field.value as? String == "120" }, "the card did not start again: \(String(describing: field.value))")

        // Emptied: the default, sent as null.
        type("", into: field, app)
        save(app)
        let cleared = waitFor(timeout: 15) { server.requests("PUT", "/api/protein-goal").count == 2 && server.answered.filter { $0.target == "/api/protein-goal" }.count == 2 }
        pause(1)
        XCTAssertTrue(cleared, "the empty goal was not saved")
        XCTAssertEqual(server.requests("PUT", "/api/protein-goal").last.map { String(decoding: $0.body, as: UTF8.self) }, #"{"protein_goal_g":null}"#)
        XCTAssertEqual(field.placeholderValue, "None")
        XCTAssertTrue((field.value as? String ?? "").isEmpty || field.value as? String == "None", "the field is not empty: \(String(describing: field.value))")

        // Today's day may be asked for each time its tab appears (not counted); Settings asks for its AI
        // estimates once for each selection.
        let asked = sent(server)
        XCTAssertEqual(Array(asked.prefix(4)), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200", "PUT /api/protein-goal 200"])
        XCTAssertEqual(asked.last, "PUT /api/protein-goal 200")
        XCTAssertTrue(
            Set(asked.dropFirst(4).dropLast()).isSubset(of: ["GET /api/days/\(today) 200", "GET /api/usage 200"]),
            "something else was sent: \(asked)"
        )
        XCTAssertEqual(asked.filter { $0 == "GET /api/usage 200" }.count, 3)
    }

    /// An account with a goal weight: its default, 1 g per pound, said under the field. While a save is
    /// out, the busy screen covers the tab bar, so a tap on another tab does nothing and the answer, a
    /// refusal, reaches the card that sent it, with the number kept.
    @MainActor
    func testTheDefaultFromTheGoalWeightAndTheTabsWaitForASave() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-kim.json", scenario: "goal-answers"))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-before.json", scenario: "goal-answers"))
        // The words of the server's handler for an error it did not expect (server/app.js), held back long
        // enough to try the tabs meanwhile.
        server.answer("PUT", "/api/protein-goal", .json(#"{"error":"Something went wrong on the server."}"#, status: 500).delayed(by: 6))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        let field = app.textFields["protein-goal"]
        reach(field, app)
        pause(1)
        snap("settings-protein-default")
        XCTAssertEqual(field.placeholderValue, "150")
        XCTAssertEqual(
            app.staticTexts["protein-goal-line"].label,
            "Left empty, it is 150 g: 1 g of protein per pound of your goal weight (150 lb). It follows your goal weight when you change it."
        )

        // Saved, and Today tapped while the answer is out: the busy screen is over the tabs.
        type("140", into: field, app)
        save(app)
        let saving = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving…")).firstMatch
        XCTAssertTrue(saving.waitForExistence(timeout: 5), "no busy screen while saving")
        let todayTab = app.tabBars.buttons["Today"]
        todayTab.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        pause(1)
        snap("settings-saving-covers-tabs")
        XCTAssertTrue(app.tabBars.buttons["Settings"].isSelected, "a tab could be selected while the save was out")
        XCTAssertFalse(todayTab.isSelected)

        // The refusal is said on the card, the number kept.
        let refusal = app.staticTexts["Something went wrong on the server."].waitForExistence(timeout: 15)
        pause(1)
        snap("settings-protein-refused")
        XCTAssertTrue(refusal, "the refusal did not reach the card")
        XCTAssertFalse(saving.exists, "the busy screen stayed")
        XCTAssertEqual(field.value as? String, "140")
        XCTAssertEqual(server.requests("PUT", "/api/protein-goal").first.map { String(decoding: $0.body, as: UTF8.self) }, #"{"protein_goal_g":140}"#)

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200", "PUT /api/protein-goal 500"])
    }

    // MARK: Helpers

    /// Puts `text` in place of what the field holds: the cursor at its end, its characters deleted. Waits
    /// for the focus before typing and for the text after it, as "Traps" in docs/ios.md says.
    @MainActor
    private func type(_ text: String, into field: XCUIElement, _ app: XCUIApplication) {
        reach(field, app)
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(waitForFocus(field), "the cursor did not go to the protein goal")
        let held = (field.value as? String).map { $0 == field.placeholderValue ? "" : $0 } ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count) + text)
        // Emptied, the field may report its placeholder as its value.
        let typed = waitFor {
            let value = field.value as? String ?? ""
            return text.isEmpty ? value.isEmpty || value == field.placeholderValue : value == text
        }
        XCTAssertTrue(typed, "the field holds \(String(describing: field.value)), not \(text)")
    }

    /// Closes the number pad with the Done over it, or, where iOS has not shown it ("Settings: the calorie
    /// goal" in docs/ios.md), by a drag down the page.
    @MainActor
    private func closeKeyboard(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        }
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "the keyboard did not close")
    }

    /// Save protein goal, with the keyboard put away first so it is not under it.
    @MainActor
    private func save(_ app: XCUIApplication) {
        if app.keyboards.firstMatch.exists { closeKeyboard(app) }
        let save = app.buttons["Save protein goal"]
        reach(save, app)
        save.tap()
    }
}
