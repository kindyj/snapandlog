import XCTest

/// Settings' "Send feedback" (`FeedbackCard`, C7 of #31), on the real server's answers kept in
/// Fixtures/settings-answers (printed on 2026-12-19; SettingsAnswers.swift in the core's tests has the same).
final class FeedbackCardTests: ScreenshotTestCase {
    private let answers = "settings-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// The card under it: where to write for help, since feedback gets no reply. The link's address is
    /// checked in the core's SupportContactTests; the simulator has no Mail to open. The button under it
    /// says the address was copied; what the clipboard holds is not read, as iOS asks the person first.
    @MainActor
    func testTheSupportAddressIsUnderTheFeedback() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        let address = app.descendants(matching: .any).matching(identifier: "support-email").firstMatch
        reach(address, app)
        snap("settings-support")
        XCTAssertEqual(address.label, "support@snapandlog.com")
        XCTAssertTrue(app.staticTexts["Contact support"].exists)
        XCTAssertTrue(app.staticTexts["For help with the app, send an email to this address:"].exists)
        XCTAssertLessThan(app.buttons["Send"].frame.minY, address.frame.minY, "the card is not under the feedback")

        let copy = app.buttons["support-copy"]
        reach(copy, app)
        XCTAssertEqual(copy.label, "Copy address")
        copy.tap()
        let said = waitFor { copy.label == "Address copied" }
        snap("settings-support-copied", after: 1)
        XCTAssertTrue(said, "the button does not say the address was copied: \(copy.label)")

        // Selected again, Settings starts the card again.
        app.tabBars.buttons["Today"].tap()
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(waitFor { copy.exists && copy.label == "Copy address" }, "the card did not start again")
    }

    /// Empty, nothing is sent; a message sent as typed, then the field empty and the thanks; another
    /// refused by the daily limit in the server's words, kept, the thanks still shown, as on the page.
    /// Selected again, Settings starts the card again.
    @MainActor
    func testAMessageSentThenOneRefused() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "POST", "/api/feedback",
            try .fixture("feedback-sent.json", scenario: answers), try .fixture("feedback-too-many.json", scenario: answers)
        )
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        // A field of several lines is a text view to the tests; found by its identifier, whatever its type.
        let field = app.descendants(matching: .any).matching(identifier: "feedback-text").firstMatch
        let placeholder = "A bug, an idea, or something that annoyed you"
        let send = app.buttons["Send"]
        reach(send, app)
        reach(field, app)
        snap("settings-feedback", after: 1)
        XCTAssertTrue(app.staticTexts["Send feedback"].exists)
        XCTAssertTrue(app.staticTexts["Tell the people who make this app what to fix or add."].exists)
        XCTAssertEqual(field.label, "Your message")
        XCTAssertTrue(isEmpty(field, placeholder), "the field does not start empty: \(String(describing: field.value))")
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@ OR placeholderValue == %@", placeholder, placeholder, placeholder)).firstMatch.exists,
            "the placeholder is not shown"
        )
        let note = "We read these, but we cannot answer: the app sends no replies, by email or here, so do not wait for a reply. "
            + "Do not write anything you want kept private. Your message is saved with your name and the time for up to 90 days, or "
            + "until you delete your account if that is sooner (backup copies keep it for up to about 120 days more)."
        // By its label: a query by text longer than 128 characters throws.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", note)).firstMatch.exists, "the note is not the page's")

        // Empty: said, nothing sent.
        reach(send, app)
        send.tap()
        let empty = app.staticTexts["Write a message first."].waitForExistence(timeout: 5)
        XCTAssertTrue(empty, "an empty message was not refused")
        XCTAssertTrue(server.requests("POST", "/api/feedback").isEmpty, "an empty message was sent")

        // Sent as typed: the field empties and the thanks is shown.
        reach(field, app)
        field.tap()
        XCTAssertTrue(waitForFocus(field), "the cursor did not go to the message")
        app.typeText("The barcode button\nis hard to find.")
        XCTAssertTrue(waitFor { field.value as? String == "The barcode button\nis hard to find." }, "the field holds \(String(describing: field.value))")
        XCTAssertTrue(app.toolbars.buttons["Done"].waitForExistence(timeout: 5), "no Done over the keyboard")
        closeKeyboard(app)
        reach(send, app)
        send.tap()
        let thanks = app.staticTexts["Thank you. Your message was sent."]
        let sentOne = thanks.waitForExistence(timeout: 15)
        reach(thanks, app)
        snap("settings-feedback-sent")
        XCTAssertTrue(sentOne, "the thanks is not shown")
        XCTAssertFalse(app.staticTexts["Write a message first."].exists, "the refusal was still said")
        XCTAssertTrue(waitFor { self.isEmpty(field, placeholder) }, "the field did not empty: \(String(describing: field.value))")
        let first = server.requests("POST", "/api/feedback").first
        XCTAssertEqual(body(first)["message"] as? String, "The barcode button\nis hard to find.")
        XCTAssertEqual(body(first).count, 1, "more than the message was sent")
        XCTAssertEqual(first?.header("Authorization"), "Bearer \(token)")

        // Another, refused: the server's words, the message kept, the thanks still shown.
        reach(field, app)
        field.tap()
        XCTAssertTrue(waitForFocus(field), "the cursor did not go to the message")
        app.typeText("One more")
        XCTAssertTrue(waitFor { field.value as? String == "One more" }, "the field holds \(String(describing: field.value))")
        closeKeyboard(app)
        reach(send, app)
        send.tap()
        let limit = app.staticTexts["You have sent 5 messages in the last 24 hours, the most an account can. Please try again tomorrow."]
        let refused = limit.waitForExistence(timeout: 15)
        reach(send, app)
        snap("settings-feedback-refused")
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertEqual(field.value as? String, "One more", "the message was not kept")
        XCTAssertTrue(thanks.exists, "the thanks went, where the page keeps it")

        // Selected again: the card starts again, nothing said.
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10))
        app.tabBars.buttons["Settings"].tap()
        reach(send, app)
        XCTAssertTrue(waitFor { !limit.exists && !thanks.exists }, "the card did not start again")
        XCTAssertTrue(isEmpty(field, placeholder), "the message is still there: \(String(describing: field.value))")

        XCTAssertTrue(waitFor { server.requests("GET", "/api/usage").count == 2 }, "Settings did not ask for its AI estimates at each selection")
        let asked = sent(server)
        XCTAssertEqual(Array(asked.prefix(5)), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200", "POST /api/feedback 201", "POST /api/feedback 429",
        ])
        XCTAssertEqual(asked.last, "GET /api/usage 200")
        XCTAssertTrue(Set(asked.dropFirst(5)).isSubset(of: ["GET /api/days/\(today) 200", "GET /api/usage 200"]), "something else was sent: \(asked)")
        XCTAssertEqual(body(server.requests("POST", "/api/feedback").last)["message"] as? String, "One more")
    }

    // MARK: Helpers

    /// The field holds nothing: its value is empty, or is the placeholder, as some fields report it.
    @MainActor
    private func isEmpty(_ field: XCUIElement, _ placeholder: String) -> Bool {
        let value = field.value as? String ?? ""
        return value.isEmpty || value == placeholder
    }

    /// Closes the keyboard with the Done over it (the field takes Return as a new line), or, where iOS has
    /// not shown it, by a drag down the page.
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
}
