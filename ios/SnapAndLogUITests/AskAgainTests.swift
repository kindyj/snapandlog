import XCTest

/// "Ask the AI again" on an unsaved estimate in the meal editor (docs/ios.md, "Ask the AI again"), and the
/// photo above it, on the real server's answers kept in Fixtures/log-answers.
final class AskAgainTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "log-answers"
    private let photoSetting = "SNAPLOG_TEST_PHOTO"

    /// A photo's estimate asked about again with other words and another weight: the same photo is sent, the
    /// busy screen covers the editor, the new estimate takes the old one's place, what was changed in its
    /// foods included, and the part of the day, the words, the weight and the photo stay. Then it is saved.
    @MainActor
    func testAskingAgainWithTheSamePhoto() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-empty.json", scenario: answers), try .fixture("day-after-log.json", scenario: answers)
        )
        let second = StubHold()
        server.answer(
            "POST", "/api/analyze",
            try .fixture("estimate-photo.json", scenario: answers), try .fixture("estimate-again.json", scenario: answers).held(by: second)
        )
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: answers))
        // Ounces, as if chosen on this phone before (LogTests.testTheWeightRowInLargerText says how).
        let app = launchApp(server, token: token, environment: [photoSetting: "1"], arguments: ["-weightUnit", "oz"])

        openLog(app)
        choosePhoto(app)
        type("Salmon with rice, roasted asparagus", into: field(app, "log-words"), app)
        type("14.1", into: app.textFields["log-weight"], app)
        app.buttons["Estimate with AI"].tap()
        let editor = app.navigationBars["Check the estimate"]
        XCTAssertTrue(editor.waitForExistence(timeout: 20), "the estimate did not open in the editor")
        snap("ask-again-photo", after: 1)
        checkThePhotoIsWhole(app)
        app.buttons["Lunch"].tap()

        // The name changed, which the new estimate will replace.
        let title = app.textFields["meal-title"]
        bring(title, app)
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        typeAndWait(" x", into: title, holding: "Salmon, rice and asparagus x")
        done(app)
        XCTAssertTrue(waitFor { title.value as? String == "Salmon, rice and asparagus x" }, "the name holds \(String(describing: title.value))")

        // The words and the weight as they were given, then changed.
        let note = field(app, "meal-note")
        bring(note, app)
        XCTAssertEqual(note.value as? String, "Salmon with rice, roasted asparagus")
        note.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.9)).tap()
        typeAndWait(", but it is trout", into: note, holding: "Salmon with rice, roasted asparagus, but it is trout")
        done(app)
        XCTAssertTrue(waitFor { note.value as? String == "Salmon with rice, roasted asparagus, but it is trout" }, "the words hold \(String(describing: note.value))")
        let weight = app.textFields["meal-weight"]
        bring(weight, app)
        XCTAssertEqual(weight.value as? String, "14.1", "the weight typed on the Log screen did not carry to the editor")
        weight.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        XCTAssertTrue(waitForFocus(weight, timeout: 30), "a tap did not give the weight the cursor")
        replaceText(in: weight, deleting: 4, with: "12")
        done(app)
        XCTAssertTrue(app.staticTexts["= 340.19 g will be sent"].waitForExistence(timeout: 5), "the grams to be sent are not said")

        let ask = app.buttons["Ask the AI again"]
        bring(ask, app)
        snap("ask-again-ready", after: 1)
        ask.tap()
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Estimating again")).firstMatch
        let covered = busy.waitForExistence(timeout: 10)
        snap("ask-again-busy")
        XCTAssertTrue(covered, "no busy screen while the estimate was out")
        XCTAssertTrue(waitFor { !editor.buttons["Back"].exists }, "Back could be pressed while the estimate was out")
        second.release()

        XCTAssertTrue(waitFor(timeout: 20) { title.value as? String == "Grilled trout, rice and green beans" }, "the new estimate is not shown: \(String(describing: title.value))")
        XCTAssertTrue(app.staticTexts["390 kcal · P 31 g · C 44 g · F 9 g"].exists, "the totals are not the new estimate's")
        XCTAssertEqual(note.value as? String, "Salmon with rice, roasted asparagus, but it is trout", "the words were not kept")
        XCTAssertEqual(weight.value as? String, "12", "the weight was not kept")
        bring(app.staticTexts["AI confidence: high"], app)
        snap("ask-again-answered", after: 1)
        XCTAssertTrue(app.images["meal-photo"].exists, "the photo was not kept")
        XCTAssertTrue(app.buttons["Lunch"].isSelected, "the part of the day was not kept")

        let asked = server.requests("POST", "/api/analyze").map { body($0) }
        XCTAssertEqual(asked.count, 2)
        let image = try XCTUnwrap(asked.first?["image"] as? String)
        XCTAssertTrue(image.hasPrefix("data:image/jpeg;base64,/9j/"), "the photo sent is not a JPEG")
        XCTAssertTrue(asked.last?["image"] as? String == image, "asking again did not send the same photo")
        XCTAssertEqual(asked.first?["weight_g"] as? Double, 399.73)
        XCTAssertEqual(asked.last?["note"] as? String, "Salmon with rice, roasted asparagus, but it is trout")
        XCTAssertEqual(asked.last?["weight_g"] as? Double, 340.19)

        app.buttons["Save meal"].tap()
        XCTAssertTrue(app.buttons["meal-1"].waitForExistence(timeout: 10), "Today does not show the new meal")
        _ = server.waitForRequest("GET", "/api/meals/1/thumb")
        let meal = body(server.requests("POST", "/api/meals").first)
        XCTAssertEqual(meal["title"] as? String, "Grilled trout, rice and green beans")
        XCTAssertEqual(meal["note"] as? String, "Salmon with rice, roasted asparagus, but it is trout")
        XCTAssertEqual(meal["slot"] as? String, "lunch")
        XCTAssertEqual(meal["source"] as? String, "photo")
        let thumb = try XCTUnwrap(meal["thumb"] as? String)
        XCTAssertTrue(thumb.hasPrefix("data:image/jpeg;base64,/9j/"), "the meal's photo was not saved")
        XCTAssertLessThan(thumb.count, image.count, "the meal keeps the AI's large copy, not the small one")

        // After each asking the account is asked for again, for what is left.
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/analyze 200", "GET /api/me 200", "POST /api/analyze 200",
            "GET /api/me 200", "POST /api/meals 201", "GET /api/days/\(today) 200", "GET /api/meals/1/thumb?v=0Yv7Ab6ohFYKd4A- 200",
        ])
    }

    /// An estimate from words, asked about again: a weight that is not one is said and nothing is sent; then
    /// a refusal in the server's words, with the estimate and everything typed kept. Words alone stay words
    /// alone. One refusal, the longest: the app shows them all alike, and what it makes of each is tested in
    /// SnapLogCore (APIErrorTests, LogFoodTests).
    @MainActor
    func testARefusalKeepsTheEstimate() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-admin.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        let refusal = "The AI needs a confirmed email address first. In Settings, add your email address and open the link we send to it. Until then you can log by barcode, by typing the numbers, or by logging a past meal again."
        server.answer(
            "POST", "/api/analyze",
            try .fixture("estimate-words.json", scenario: answers), try .fixture("estimate-needs-email.json", scenario: answers)
        )
        let app = launchApp(server, token: token, arguments: ["-weightUnit", "g"])

        openLog(app)
        type("two scrambled eggs on toast", into: field(app, "log-words"), app)
        app.buttons["Estimate with AI"].tap()
        XCTAssertTrue(app.navigationBars["Check the estimate"].waitForExistence(timeout: 20), "the estimate did not open in the editor")
        let title = app.textFields["meal-title"]
        let weight = app.textFields["meal-weight"]
        let ask = app.buttons["Ask the AI again"]

        // "0" is a number the keyboard can type and a weight nobody can give.
        bring(weight, app)
        type("0", into: weight, app)
        bring(ask, app)
        ask.tap()
        let why = "The weight of the food must be more than 0 and at most 20,000 grams (about 705 oz or 44 lb). Leave it empty if you did not weigh it."
        // Under the field, and above Save.
        XCTAssertTrue(waitFor { said(why, app).count == 2 }, "a weight of 0 was not refused above Save")
        XCTAssertEqual(server.requests("POST", "/api/analyze").count, 1, "a weight that is not one was sent")
        bring(weight, app)
        weight.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        XCTAssertTrue(waitForFocus(weight, timeout: 30), "a tap did not give the weight the cursor")
        replaceText(in: weight, deleting: 1, with: "")
        done(app)

        bring(ask, app)
        ask.tap()
        let shown = said(refusal, app).firstMatch.waitForExistence(timeout: 10)
        snap("ask-again-refused", after: 1)
        XCTAssertTrue(shown, "the refusal was not shown in the server's words")
        XCTAssertTrue(app.navigationBars["Check the estimate"].exists, "a refusal left the editor")
        XCTAssertEqual(title.value as? String, "Scrambled eggs on toast", "a refusal lost the estimate")
        XCTAssertEqual(field(app, "meal-note").value as? String, "two scrambled eggs on toast")
        XCTAssertTrue(app.staticTexts["262 kcal · P 16 g · C 16 g · F 15 g"].exists, "the foods were not kept")
        let bodies = server.requests("POST", "/api/analyze").map(\.bodyText)
        XCTAssertEqual(bodies, Array(repeating: #"{"image":null,"note":"two scrambled eggs on toast"}"#, count: 2))
    }

    /// The editor of a photo's estimate at the largest text size: the photo is whole; the AI's words, the
    /// weight field with its unit under it, and "Ask the AI again" can be scrolled clear of the totals at the
    /// foot, and their words are drawn whole.
    @MainActor
    func testTheLargestTextSize() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        server.answer("POST", "/api/analyze", try .fixture("estimate-photo.json", scenario: answers))
        let app = launchApp(
            server, token: token, environment: [photoSetting: "1"],
            arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL", "-weightUnit", "oz"]
        )

        openLog(app)
        choosePhoto(app)
        let estimate = app.buttons["Estimate with AI"]
        reach(estimate, app)
        estimate.tap()
        XCTAssertTrue(app.navigationBars["Check the estimate"].waitForExistence(timeout: 20), "the estimate did not open in the editor")
        snap("ask-again-largest-text-photo", after: 1)
        checkThePhotoIsWhole(app)
        let largest = UIContentSizeCategory.accessibilityExtraExtraExtraLarge
        checkWordsAreWhole(app.staticTexts["AI confidence: medium"], style: .subheadline, at: largest, app)
        checkWordsAreWhole(said("The salmon looks about 5 oz beside the fork. A teaspoon of oil is counted for the asparagus, which looks roasted.", app).firstMatch, style: .subheadline, at: largest, app)

        let weight = app.textFields["meal-weight"]
        bring(weight, app)
        snap("ask-again-largest-text-weight", after: 1)
        checkWordsAreWhole(weight, "14.1", at: largest, app)
        let unit = app.descendants(matching: .any)["meal-unit"].firstMatch
        bring(unit, app)
        XCTAssertGreaterThan(unit.frame.minY, weight.frame.maxY - 1, "the unit menu is not under the field")
        checkWordsAreWhole(unit, "oz (ounces)", at: largest, app)
        let ask = app.buttons["Ask the AI again"]
        bring(ask, app)
        snap("ask-again-largest-text-button", after: 1)
        XCTAssertGreaterThan(ask.frame.minY, unit.frame.maxY - 1, "the unit menu runs over Ask the AI again")
        // `WideButton`'s 14 points at each side of its words.
        checkWordsAreWhole(ask, at: largest, padding: 28, app)
        XCTAssertTrue(ask.isHittable, "Ask the AI again cannot be tapped")
    }

    // MARK: Helpers

    /// The Log screen from Today.
    @MainActor
    private func openLog(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10), "the Log screen did not open")
    }

    /// The test photo, 1500 by 2000 pixels as shown.
    @MainActor
    private func choosePhoto(_ app: XCUIApplication) {
        app.buttons["photo-pick"].tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        XCTAssertTrue(app.images["log-photo"].waitForExistence(timeout: 10), "the photo was not shown")
    }

    /// The editor's photo is as wide for its height as the test photo is, not a square cut out of it.
    @MainActor
    private func checkThePhotoIsWhole(_ app: XCUIApplication) {
        let photo = app.images["meal-photo"]
        XCTAssertTrue(photo.exists || photo.waitForExistence(timeout: 10), "the editor does not show the photo")
        XCTAssertEqual(photo.frame.height, 320, accuracy: 1, "\(photo.frame)")
        XCTAssertEqual(photo.frame.width, 240, accuracy: 1, "the photo is cropped: \(photo.frame)")
    }

    /// The lines on screen that say exactly `text`, which may be too long for a query by subscript.
    @MainActor
    private func said(_ text: String, _ app: XCUIApplication) -> XCUIElementQuery {
        app.staticTexts.matching(NSPredicate(format: "label == %@", text))
    }

    /// A field by its identifier: one that grows with its text may be shown to the tests as a text view.
    @MainActor
    private func field(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let asField = app.textFields[id]
        if asField.waitForExistence(timeout: 5) { return asField }
        return app.textViews[id]
    }

    /// Types into the field, then puts the keyboard away.
    @MainActor
    private func type(_ text: String, into field: XCUIElement, _ app: XCUIApplication) {
        XCTAssertTrue(field.waitForExistence(timeout: 5), "no field \(field)")
        field.tap()
        XCTAssertTrue(waitForFocus(field, timeout: 30), "a tap did not give \(field) the cursor")
        typeAndWait(text, into: field)
        done(app)
        XCTAssertTrue(waitFor { field.value as? String == text }, "the field holds \(String(describing: field.value))")
    }

    /// Puts the keyboard away and waits until it has gone: it goes in a process of its own, which XCTest's
    /// wait for the app does not cover, and a tap made before then on a field it covered lands on it.
    @MainActor
    private func done(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 30), "the keyboard did not go")
    }

    /// Scrolls the editor in slow drags until `element` is whole between the title bar and the card at the
    /// foot: a tap on a part under that card lands on the card. Each drag is made in the page's left margin,
    /// where no control takes the touch: in the right one it can take hold of the scroll indicator, which
    /// scrolls the page the other way.
    @MainActor
    private func bring(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        let screen = app.windows.firstMatch.frame
        let top = app.navigationBars.firstMatch.frame.maxY
        let foot = app.descendants(matching: .any)["meal-totals"].firstMatch
        XCTAssertTrue(foot.exists, "the editor's totals were not found", file: file, line: line)
        func clear() -> Bool {
            element.frame.minY >= top && element.frame.maxY <= foot.frame.minY
        }
        for _ in 0..<20 {
            if clear() { break }
            // How far it is from the middle of the space, at most a quarter of the screen at a time.
            let away = (element.frame.midY - (top + foot.frame.minY) / 2) / screen.height
            let by = min(0.25, max(0.03, abs(away)))
            let (from, to) = away > 0 ? (0.45, 0.45 - by) : (0.2, 0.2 + by)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: from)).press(
                forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: to)),
                withVelocity: .slow, thenHoldForDuration: 0.3
            )
        }
        XCTAssertTrue(clear(), "\(element) could not be scrolled clear: \(element.frame), the foot \(foot.frame)", file: file, line: line)
    }
}
