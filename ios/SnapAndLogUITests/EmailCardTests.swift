import XCTest

/// Settings' email address card (`EmailCard`, C8), on the server's answers kept in
/// Fixtures/email-answers (with the day from today-answers and Settings' AI estimates from
/// settings-answers).
final class EmailCardTests: ScreenshotTestCase {
    private let answers = "email-answers"
    private let token = "a-made-up-token-for-the-ui-tests-000000000"
    private let domainRefused = "Email cannot be delivered to nomail.example, so the link would never arrive. Check the address for a typo."
    private let capRefused = "This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours."

    /// No address: an empty form sends nothing, nor does one that is not an address; a domain that takes
    /// no mail and a wrong password are said with what was typed kept; then the address is added, and the
    /// card says where its link went and that it is not confirmed.
    @MainActor
    func testAddingAnAddress() throws {
        let server = try signedIn(as: "me-none.json")
        server.answer(
            "PUT", "/api/me/email",
            try .fixture("refused-domain.json", scenario: answers), try .fixture("refused-password.json", scenario: answers),
            try .fixture("me-unconfirmed.json", scenario: answers)
        )
        let app = openSettings(server)

        let status = app.staticTexts["email-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10), "Settings shows no email card")
        let add = app.buttons["Add the address"]
        reach(add, app)
        snap("settings-email-none")
        XCTAssertEqual(status.label, "None.")
        XCTAssertTrue(says("Without a confirmed email address, a forgotten password cannot be reset.", app).exists)
        XCTAssertFalse(app.buttons["Send the link again"].exists)
        XCTAssertFalse(app.buttons["Remove the address"].exists)

        // Nothing typed: nothing sent, it is said, the cursor in the address.
        add.tap()
        XCTAssertTrue(says("Type your email address.", app).waitForExistence(timeout: 10), "an empty address was not said")
        snap("settings-email-empty", after: 1)
        let address = app.textFields["email-address"]
        XCTAssertTrue(waitForFocus(address), "the cursor did not go to the address")

        // Not an address: said, nothing sent.
        app.typeText("sam\n")
        let password = app.secureTextFields["email-password"]
        XCTAssertTrue(waitForFocus(password), "Next did not go to the password")
        app.typeText("longenough\n")
        let notOne = says("Enter an email address", app).waitForExistence(timeout: 10)
        snap("settings-email-not-an-address")
        XCTAssertTrue(notOne, "an address that is none was not said")
        XCTAssertTrue(server.requests("PUT", "/api/me/email").isEmpty, "it was sent")

        // A domain that takes no mail.
        XCTAssertTrue(waitForFocus(address), "the cursor did not go back to the address")
        app.typeText("@nomail.example\n")
        XCTAssertTrue(waitForFocus(password), "Next did not go to the password")
        app.typeText("\n")
        let domain = says(domainRefused, app).waitForExistence(timeout: 10)
        snap("settings-email-domain-refused")
        XCTAssertTrue(domain, "the domain's refusal was not said")
        XCTAssertEqual(address.value as? String, "sam@nomail.example", "what was typed is not kept")

        // Another address, and the password refused.
        retype(address, deleting: "sam@nomail.example", "sam@example.com", app)
        reach(add, app)
        add.tap()
        let wrong = says("Wrong password.", app).waitForExistence(timeout: 10)
        snap("settings-email-wrong-password")
        XCTAssertTrue(wrong, "a wrong password was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a wrong password signed out")
        XCTAssertFalse(says(domainRefused, app).exists, "the refusal before is still said")

        // Taken: where the link went, and the address waiting for it.
        reach(add, app)
        add.tap()
        let sentTo = says("A link is on its way to sam@example.com; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder.", app)
        let added = sentTo.waitForExistence(timeout: 10)
        pause(1)
        reach(app.buttons["Send the link again"], app)
        snap("settings-email-added")
        XCTAssertTrue(added, "where the link went was not said")
        XCTAssertEqual(status.label, "sam@example.com: not confirmed yet. Open the link we emailed to it; the link works for 24 hours.")
        XCTAssertTrue(app.buttons["Change the address"].exists)
        XCTAssertTrue(app.buttons["Remove the address"].exists)
        XCTAssertFalse(says("Wrong password.", app).exists)

        let puts = server.requests("PUT", "/api/me/email")
        XCTAssertEqual(puts.map { body($0)["email"] as? String }, ["sam@nomail.example", "sam@example.com", "sam@example.com"])
        for put in puts {
            XCTAssertEqual(body(put)["password"] as? String, "longenough")
            XCTAssertEqual(put.header("Authorization"), "Bearer \(token)")
        }
        XCTAssertTrue(server.requests("GET", "/api/config").isEmpty, "an account with no address asked for the config")
    }

    /// An address not confirmed: "Send the link again", refused at the day's cap and then sent. Back from
    /// the browser, where the link was opened, the card says it is confirmed.
    @MainActor
    func testSendingTheLinkAgainThenConfirmed() throws {
        let server = try signedIn(as: "me-unconfirmed.json", "me-unconfirmed.json", "me-confirmed.json")
        server.answer(
            "POST", "/api/me/email/resend",
            try .fixture("refused-cap.json", scenario: answers), try .fixture("resent.json", scenario: answers)
        )
        let app = openSettings(server)

        let again = app.buttons["Send the link again"]
        XCTAssertTrue(again.waitForExistence(timeout: 10), "no way to send the link again")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "Settings did not ask whether it is confirmed")
        reach(again, app)
        snap("settings-email-unconfirmed")

        again.tap()
        let capped = says(capRefused, app).waitForExistence(timeout: 10)
        snap("settings-email-resend-capped")
        XCTAssertTrue(capped, "the cap was not said")

        reach(again, app)
        again.tap()
        let note = says("A new link is on its way to sam@example.com; it can take a minute or two. At most 3 emails an hour go to one address.", app)
        let resent = note.waitForExistence(timeout: 10)
        snap("settings-email-resent")
        XCTAssertTrue(resent, "sending again was not said")
        XCTAssertFalse(says(capRefused, app).exists, "the refusal is still said")
        XCTAssertEqual(server.requests("POST", "/api/me/email/resend").count, 2)

        // Away to the browser and back.
        XCUIDevice.shared.press(.home)
        app.activate()
        let status = app.staticTexts["email-status"]
        let confirmed = #"sam@example.com: confirmed. If you forget your password, "Forgot password?" on the sign-in screen emails it a link."#
        let shown = waitFor { status.exists && status.label == confirmed }
        let noteGone = note.waitForNonExistence(timeout: 5)
        // The whole card, to where its note was.
        reach(app.buttons["Sign out"], app)
        snap("settings-email-confirmed", after: 1)
        XCTAssertTrue(shown, "coming back did not show the address confirmed: \(status.label)")
        XCTAssertFalse(again.exists, "a confirmed address still offers to send its link")
        XCTAssertTrue(noteGone, "a confirmed address still says its link is on the way")
    }

    /// A confirmed address: changing it to itself is refused; another replaces it, unconfirmed; removing
    /// it takes the password, and then there is none.
    @MainActor
    func testChangingAndRemovingTheAddress() throws {
        let server = try signedIn(as: "me-confirmed.json")
        server.answer(
            "PUT", "/api/me/email",
            try .fixture("refused-already-confirmed.json", scenario: answers), try .fixture("me-changed.json", scenario: answers)
        )
        server.answer(
            "DELETE", "/api/me/email",
            try .fixture("refused-password.json", scenario: answers), try .fixture("me-none.json", scenario: answers)
        )
        let app = openSettings(server)

        let change = app.buttons["Change the address"]
        XCTAssertTrue(change.waitForExistence(timeout: 10), "no way to change the address")
        let address = app.textFields["email-address"]
        reach(address, app)
        address.tap()
        app.typeText("sam@example.com\n")
        XCTAssertTrue(waitForFocus(app.secureTextFields["email-password"]), "Next did not go to the password")
        app.typeText("longenough\n")
        let same = says("That is already this account's confirmed address.", app).waitForExistence(timeout: 10)
        snap("settings-email-already-confirmed")
        XCTAssertTrue(same, "the refusal was not said")

        retype(address, deleting: "sam@example.com", "sam.lee@example.com", app)
        reach(change, app)
        change.tap()
        let status = app.staticTexts["email-status"]
        let changed = waitFor { status.label.hasPrefix("sam.lee@example.com: not confirmed yet.") }
        snap("settings-email-changed", after: 1)
        XCTAssertTrue(changed, "the new address is not shown: \(status.label)")
        XCTAssertFalse(says("That is already this account's confirmed address.", app).exists)
        XCTAssertTrue(waitFor { (address.value as? String ?? "").isEmpty }, "what was typed is still there: \(String(describing: address.value))")

        // Remove with no password: sent as the page sends it, and refused.
        let remove = app.buttons["Remove the address"]
        reach(remove, app)
        remove.tap()
        let wrong = says("Wrong password.", app).waitForExistence(timeout: 10)
        snap("settings-email-remove-refused")
        XCTAssertTrue(wrong, "a wrong password was not said")

        let password = app.secureTextFields["email-password"]
        reach(password, app)
        password.tap()
        typeAndWait("longenough", into: password)
        // The keyboard put away by a drag down the page, so it covers no button. In the page's margin: a
        // drag that starts on a field with the cursor moves the cursor, and scrolls nothing.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.95)))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "the keyboard did not close")
        reach(remove, app)
        remove.tap()
        let gone = says("The address is removed.", app).waitForExistence(timeout: 10)
        snap("settings-email-removed", after: 1)
        XCTAssertTrue(gone, "the removal was not said")
        XCTAssertTrue(waitFor { status.label == "None." }, "the address is still shown: \(status.label)")
        XCTAssertFalse(remove.exists)
        XCTAssertTrue(app.buttons["Add the address"].exists)

        XCTAssertEqual(server.requests("DELETE", "/api/me/email").map { body($0)["password"] as? String }, ["", "longenough"])
        XCTAssertEqual(server.requests("PUT", "/api/me/email").map { body($0)["email"] as? String }, ["sam@example.com", "sam.lee@example.com"])
    }

    /// A server that cannot send email: an address is shown, with no way to change it.
    @MainActor
    func testAServerWithNoEmail() throws {
        let server = try signedIn(as: "me-unconfirmed.json")
        server.answer("GET", "/api/config", try .fixture("config-mail-off.json", scenario: answers))
        let app = openSettings(server)

        let line = says("Email is not set up on this server yet, so the address cannot be changed now.", app)
        let said = line.waitForExistence(timeout: 10)
        if said { reach(line, app) }
        snap("settings-email-mail-off")
        XCTAssertTrue(said, "it was not said that email is not set up")
        XCTAssertFalse(app.textFields["email-address"].exists)
        XCTAssertFalse(app.buttons["Send the link again"].exists)
    }

    // MARK: Helpers

    /// A server for an account GET /api/me answers with `accounts` in turn, the last repeating.
    @MainActor
    private func signedIn(as accounts: String...) throws -> StubServer {
        let server = try startServer(answers, "settings-answers")
        let me = try accounts.map { try StubAnswer.fixture($0, scenario: answers) }
        switch me.count {
        case 1: server.answer("GET", "/api/me", me[0])
        case 3: server.answer("GET", "/api/me", me[0], me[1], me[2])
        default: XCTFail("One account, or three")
        }
        server.answer("GET", "/api/config", try .fixture("config.json", scenario: answers))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        return server
    }

    @MainActor
    private func openSettings(_ server: StubServer) -> XCUIApplication {
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        return app
    }

    /// Takes `old` out of `field` from its end and types `new`.
    @MainActor
    private func retype(_ field: XCUIElement, deleting old: String, _ new: String, _ app: XCUIApplication) {
        reach(field, app)
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        XCTAssertTrue(waitForFocus(field), "the address did not take the cursor")
        replaceText(in: field, deleting: old.count, with: new)
        // The keyboard put away by a drag down the page, so it covers no button. In the page's margin: a
        // drag that starts on a field with the cursor moves the cursor, and scrolls nothing.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.95)))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "the keyboard did not close")
    }

    /// The static text saying exactly `words`: by a predicate, as a subscript refuses over 128 characters.
    @MainActor
    private func says(_ words: String, _ app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
    }
}
