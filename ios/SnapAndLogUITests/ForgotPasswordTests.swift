import XCTest

/// "Forgot password?" on the sign-in screen (#31, A1), on the real server's answers kept in
/// Fixtures/sign-up-answers. The emailed link opens the website; nothing here follows it.
final class ForgotPasswordTests: ScreenshotTestCase {
    private let answers = "sign-up-answers"

    /// The page's words; nothing typed, and an address that is not one, held back as Safari holds them;
    /// the server's refusals in its words; then sent, with the address named. Back to sign-in, and in
    /// again: the screen starts empty, as the page's does.
    @MainActor
    func testAskingForALink() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-mail.json", scenario: answers))
        server.answer(
            "POST", "/api/password/forgot",
            try .fixture("forgot-not-an-address.json", scenario: answers),
            try .fixture("forgot-too-many.json", scenario: answers),
            try .fixture("forgot-taken.json", scenario: answers)
        )
        let app = launchApp(server)

        let forgot = app.buttons["Forgot password?"]
        XCTAssertTrue(forgot.waitForExistence(timeout: 30), "Forgot password? is not offered with email on")
        forgot.tap()

        let email = app.textFields["forgot-email"]
        let opened = email.waitForExistence(timeout: 10)
        snap("forgot-password", after: 1)
        XCTAssertTrue(opened, "Forgot password did not open")
        XCTAssertTrue(app.staticTexts["Forgot password"].exists)
        XCTAssertTrue(app.staticTexts["Type the email address you confirmed on your account, and we will email it a link to choose a new password."].exists)
        // With Apple on, the line under the form names where an account with no password signs in.
        XCTAssertTrue(starting("Only an account with a confirmed email address can be reset this way. An account made with Google or Apple has no password:", app).exists)

        // Nothing typed: nothing sent, it is said, the cursor in the field.
        ask(app)
        let noAddress = app.staticTexts["Type your email address."]
        XCTAssertTrue(noAddress.waitForExistence(timeout: 10), "an empty address was not said")
        snap("forgot-password-empty", after: 1)
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/password/forgot").isEmpty, "an empty address was sent")

        // Not an address: Safari's words, nothing sent.
        XCTAssertTrue(waitForFocus(email), "the cursor did not go to the address")
        typeAndWait("sam", into: email)
        XCTAssertFalse(noAddress.exists, "it is still said of an address that is typed")
        ask(app)
        XCTAssertTrue(app.staticTexts["Enter an email address"].waitForExistence(timeout: 10), "an address that is not one was not held back")
        XCTAssertTrue(server.requests("POST", "/api/password/forgot").isEmpty, "an address that is not one was sent")

        // Emptied: only that it is empty is said, not also what was wrong with the address before.
        replace(email, with: "", app)
        ask(app)
        XCTAssertTrue(noAddress.waitForExistence(timeout: 10), "an empty address was not said again")
        XCTAssertTrue(app.staticTexts["Enter an email address"].waitForNonExistence(timeout: 5), "the refusal before is still said")

        // One Safari lets through and the server does not: its words.
        replace(email, with: "sam@localhost", app)
        ask(app)
        XCTAssertTrue(said("That is not an email address.", answer: 1, server, app))
        snap("forgot-password-refused")

        // The visitor's asks for email this hour are used up: its words.
        replace(email, with: " sam@example.com ", app)
        ask(app)
        XCTAssertTrue(said("A lot of emails have been asked for from your network in the last hour. Try again in an hour.", answer: 2, server, app))
        XCTAssertFalse(app.staticTexts["That is not an email address."].exists, "the earlier refusal was still said")

        // Taken: the form gives way to what happens next, naming the address as sent.
        ask(app)
        let sentWords = starting("If sam@example.com is confirmed on an account here, an email with a link", app)
        let taken = sentWords.waitForExistence(timeout: 10)
        snap("forgot-password-sent")
        XCTAssertTrue(taken, "the screen did not say the link is on its way")
        XCTAssertEqual(sentWords.label, "If sam@example.com is confirmed on an account here, an email with a link to choose a new password is on its way. It can take a minute or two; look in your spam folder too. The link works once, for 1 hour. If one came in the last hour and you have not used it, use the newest: while it works, a new one may not be sent. Once it has run out, ask again.")
        XCTAssertFalse(email.exists, "the form is still there")
        XCTAssertFalse(app.buttons["Email me a link"].exists)

        let sentBodies = server.requests("POST", "/api/password/forgot").map { body($0)["email"] as? String }
        XCTAssertEqual(sentBodies, ["sam@localhost", "sam@example.com", "sam@example.com"])
        XCTAssertTrue(server.requests.allSatisfy { $0.header("Authorization") == nil }, "a request carried a token")

        // Back to sign-in, then in again: empty, with nothing said.
        let back = app.buttons["Back to sign-in"]
        reach(back, app)
        back.tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 10), "Back to sign-in did not come back")
        XCTAssertFalse(app.staticTexts["A lot of emails have been asked for from your network in the last hour. Try again in an hour."].exists)
        reach(forgot, app)
        forgot.tap()
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        XCTAssertEqual(email.value as? String ?? "", "", "the address typed before was kept")
        XCTAssertFalse(sentWords.exists, "the link sent before is still said")
        XCTAssertEqual(sent(server), [
            "GET /api/config 200", "POST /api/password/forgot 400", "POST /api/password/forgot 429", "POST /api/password/forgot 200",
        ])
    }

    // MARK: Helpers

    /// A text over 128 characters cannot be a query's identifier: a query that long throws.
    @MainActor
    private func starting(_ words: String, _ app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
    }

    @MainActor
    private func ask(_ app: XCUIApplication) {
        let button = app.buttons["Email me a link"]
        reach(button, app)
        button.tap()
    }

    /// Empties a text field and types `text` in it.
    @MainActor
    private func replace(_ field: XCUIElement, with text: String, _ app: XCUIApplication) {
        reach(field, app)
        field.tap()
        let old = (field.value as? String) ?? ""
        replaceText(in: field, deleting: old.count, with: text)
    }

    /// Waits for the `answer`th answer to POST /api/password/forgot, then for these words under the form.
    @MainActor
    private func said(_ words: String, answer: Int, _ server: StubServer, _ app: XCUIApplication) -> Bool {
        let answered = waitFor {
            server.answered.filter { $0.method == "POST" && $0.target == "/api/password/forgot" }.count == answer
        }
        XCTAssertTrue(answered, "the ask was not sent \(answer) times")
        return app.staticTexts[words].waitForExistence(timeout: 10)
    }
}
