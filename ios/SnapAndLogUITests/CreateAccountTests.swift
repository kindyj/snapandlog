import XCTest

/// Making an account with a name and password on the sign-in screen (#31, A1), on the real server's answers
/// kept in Fixtures/sign-up-answers, with Today's empty day from Fixtures/today-answers.
final class CreateAccountTests: ScreenshotTestCase {
    private let answers = "sign-up-answers"
    /// The token in register-*.json.
    private let token = "a-made-up-token-for-the-ui-tests-000000000"

    /// With the invite code asked for and email on: what is typed on sign-in carried over; what Safari
    /// would hold back held back in its words, with nothing sent (empty fields, a short password, an
    /// address that is not one); then the server's refusals of an address, of no box ticked and of a
    /// name taken, each in its own words, and a changed wording shown with its box unticked (the refusals
    /// that are only words are tested in SnapLogCore, PasswordSignUpTests); and made, the account reaches Today with its token.
    @MainActor
    func testAnInviteSignUpThroughEveryRefusal() throws {
        let server = try startServer(answers)
        let config = try StubAnswer.fixture("config-mail.json", scenario: answers)
        server.answer("GET", "/api/config", config, config, try .newConsent("config-mail.json", scenario: answers))
        server.answer(
            "POST", "/api/register",
            try .fixture("register-bad-email.json", scenario: answers),
            try .fixture("register-no-adult.json", scenario: answers),
            try .fixture("register-name-taken.json", scenario: answers),
            try .fixture("register-old-consent.json", scenario: answers),
            try .fixture("register-no-consent.json", scenario: answers),
            try .fixture("register-made.json", scenario: answers)
        )
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server)

        // Sign-in, with email on: "Forgot password?" and "Create a new account". A name typed here is kept.
        let createNew = app.buttons["Create a new account"]
        XCTAssertTrue(createNew.waitForExistence(timeout: 30), "there is no way to make an account")
        XCTAssertTrue(app.buttons["Forgot password?"].waitForExistence(timeout: 10), "Forgot password? is not offered with email on")
        snap("sign-in-with-email", after: 1)
        app.textFields["Name"].tap()
        typeAndWait("Pat", into: app.textFields["Name"])
        reach(createNew, app)
        createNew.tap()

        // The form: the page's fields and words, the consent the server's.
        let password = app.secureTextFields["Password (8 or more characters)"]
        let opened = password.waitForExistence(timeout: 10)
        snap("sign-up-form", after: 1)
        XCTAssertTrue(opened, "the form did not open")
        XCTAssertEqual(app.textFields["Name"].value as? String, "Pat", "the name typed on sign-in was not kept")
        XCTAssertTrue(app.textFields["signup-email"].exists, "the address is not asked for with email on")
        XCTAssertTrue(starting("Without a confirmed email address, a forgotten password cannot be reset. It is used only", app).exists)
        XCTAssertTrue(app.textFields["signup-code"].exists, "the invite code is not asked for")
        let consent = checkBox("signup-consent", app)
        XCTAssertTrue(consent.label.hasPrefix("I agree that Snap and Log collects and keeps my health data"), "the consent is not the server's words")
        XCTAssertTrue(consent.label.hasSuffix("or by emailing privacy@snapandlog.com."), "the consent's words are cut short")
        XCTAssertEqual(checkBox("signup-adult", app).label, "I am 18 or older.")
        XCTAssertFalse(app.buttons["Forgot password?"].exists, "Forgot password? shows while making an account")
        let appleNote = app.staticTexts["After you continue with Apple, you will be asked for a name and the invite code, and to tick two boxes."]
        reach(appleNote, app)
        snap("sign-up-form-foot")
        XCTAssertTrue(app.buttons["apple-sign-in"].exists, "Apple's button is not offered while making an account")
        XCTAssertTrue(app.buttons["I already have an account"].exists)

        // No password: nothing is sent, and it is said.
        create(app)
        XCTAssertTrue(app.staticTexts["Type a password."].waitForExistence(timeout: 10), "an empty password was not said")
        snap("sign-up-empty-password", after: 1)
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/register").isEmpty, "a form with no password was sent")

        // A password of 5: Safari's words, nothing sent.
        reach(password, app)
        password.tap()
        typeAndWait("short", into: password)
        create(app)
        let tooShort = app.staticTexts["Use at least 8 characters"].waitForExistence(timeout: 10)
        snap("sign-up-short-password")
        XCTAssertTrue(tooShort, "a short password was not held back in Safari's words")
        XCTAssertTrue(server.requests("POST", "/api/register").isEmpty, "a short password was sent")

        // Back to sign-in and here again: what was said goes, what was typed stays.
        let haveOne = app.buttons["I already have an account"]
        reach(haveOne, app)
        haveOne.tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Use at least 8 characters"].exists, "going back to sign-in kept what was said")
        reach(createNew, app)
        createNew.tap()
        XCTAssertTrue(password.waitForExistence(timeout: 10))
        XCTAssertEqual(app.textFields["Name"].value as? String, "Pat")

        // The password made long enough: emptied, as a password field empties when typed in again, then typed.
        reach(password, app)
        password.tap()
        replaceText(in: password, deleting: 5, with: "longenough")

        // An address that is not one: Safari's words, nothing sent.
        let email = app.textFields["signup-email"]
        replace(email, with: "pat at example", app)
        create(app)
        let notAnAddressWords = app.staticTexts["Enter an email address"]
        let notAnAddress = notAnAddressWords.waitForExistence(timeout: 10)
        pause(1)
        snap("sign-up-not-an-address")
        XCTAssertTrue(notAnAddress, "an address that is not one was not held back in Safari's words")
        XCTAssertTrue(server.requests("POST", "/api/register").isEmpty, "an address that is not one was sent")
        // Said under the field, where Safari's bubble shows, and in sight above the keyboard.
        let under = notAnAddressWords.frame.minY - email.frame.maxY
        XCTAssertTrue(under >= 0 && under < 40, "Safari's words are not under the address (\(under) points below it)")
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            XCTAssertLessThan(notAnAddressWords.frame.maxY, keyboard.frame.minY, "Safari's words are under the keyboard")
        }
        XCTAssertGreaterThan(notAnAddressWords.frame.minY, app.windows.firstMatch.frame.minY, "Safari's words are above the screen")

        // One Safari lets through, and no code: the cursor goes to the code, nothing sent. Then the
        // server's words for the address.
        replace(email, with: "pat@localhost", app)
        create(app)
        XCTAssertTrue(app.staticTexts["Type the invite code."].waitForExistence(timeout: 10), "an empty code was not said")
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/register").isEmpty, "an empty invite code was sent")
        XCTAssertTrue(waitForFocus(app.textFields["signup-code"]), "the cursor did not go to the invite code")
        typeAndWait("waffles", into: app.textFields["signup-code"])
        create(app)
        XCTAssertTrue(said("That is not an email address. Fix it, or leave it out.", answer: 1, server, app))
        let first = body(server.requests("POST", "/api/register").last)
        XCTAssertEqual(first["name"] as? String, "Pat")
        XCTAssertEqual(first["password"] as? String, "longenough")
        XCTAssertEqual(first["email"] as? String, "pat@localhost")
        XCTAssertEqual(first["familyCode"] as? String, "waffles")
        XCTAssertEqual(first["adult"] as? Bool, false)
        XCTAssertEqual(first["health_consent"] as? Bool, false)
        XCTAssertEqual(first["consent_version"] as? String, "2026-12-22")

        // The address left out: not sent. Then neither box: the server's words for the first.
        replace(email, with: "", app)
        create(app)
        XCTAssertTrue(said("Tick the box to say you are 18 or older. Snap and Log is for adults only.", answer: 2, server, app))
        snap("sign-up-refused")
        XCTAssertNil(body(server.requests("POST", "/api/register").last)["email"], "an empty address was sent")

        // Both ticked. A name taken: the wording is checked again and is the same, so the box stays ticked.
        tick("signup-adult", app)
        tick("signup-consent", app)
        create(app)
        XCTAssertTrue(said("That name is taken.", answer: 3, server, app))
        let ticked = body(server.requests("POST", "/api/register").last)
        XCTAssertEqual(ticked["adult"] as? Bool, true)
        XCTAssertEqual(ticked["health_consent"] as? Bool, true)
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 2 }, "the wording was not checked again")
        XCTAssertEqual(checkBox("signup-consent", app).value as? String, "Ticked")
        pause(1)

        // The wording changed: its new words, the box to tick again, and the app's own sentence in place of
        // the server's, which says to reload the page.
        create(app)
        XCTAssertTrue(said("The wording of the health data consent has changed since this screen opened. Read it again, and tick the box if you agree.", answer: 4, server, app))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 3 }, "the wording was not checked again")
        XCTAssertTrue(waitFor { self.checkBox("signup-consent", app).label.hasPrefix("I agree to a new wording") }, "the new wording is not shown")
        snap("sign-up-new-wording")
        XCTAssertEqual(checkBox("signup-consent", app).value as? String, "Not ticked")
        create(app)
        XCTAssertTrue(said("Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it.", answer: 5, server, app))
        let unticked = body(server.requests("POST", "/api/register").last)
        XCTAssertEqual(unticked["health_consent"] as? Bool, false, "the box was not unticked for the new wording")
        XCTAssertEqual(unticked["consent_version"] as? String, "2026-12-09")

        tick("signup-consent", app)

        // Made: Today, asked with the new account's token, and nothing said of a link.
        create(app)
        let made = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("sign-up-made")
        XCTAssertTrue(made, "the new account did not reach Today")
        XCTAssertFalse(starting("A link is on its way", app).exists, "Today spoke of a link with no address given")
        let last = body(server.requests("POST", "/api/register").last)
        XCTAssertEqual(last["consent_version"] as? String, "2026-12-09", "the new wording's version was not sent")
        XCTAssertEqual(last["health_consent"] as? Bool, true)
        XCTAssertEqual(last["familyCode"] as? String, "waffles")
        XCTAssertEqual(sent(server), [
            "GET /api/config 200",
            "POST /api/register 400", "POST /api/register 400",
            "POST /api/register 409", "GET /api/config 200",
            "POST /api/register 409", "GET /api/config 200",
            "POST /api/register 400", "POST /api/register 201",
            "GET /api/days/\(today) 200",
        ])
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").first?.header("Authorization"), "Bearer \(token)")
        XCTAssertTrue(server.requests.filter { $0.path != "/api/days/\(today)" }.allSatisfy { $0.header("Authorization") == nil })
    }

    /// At a larger text size. The config could not be had: sign-in still shows, and the form says so,
    /// with "Try again". Then open sign-up: no invite code, the line under the address says the AI needs
    /// it confirmed, and the form reads down to its button. Made with an address, Today says where the
    /// link went.
    @MainActor
    func testAnOpenSignUpWithAnAddressSaysWhereTheLinkWent() throws {
        let server = try startServer(answers)
        let busy = StubAnswer.json(#"{"error":"The server is busy. Try again in a few seconds."}"#, status: 503)
        server.answer("GET", "/api/config", busy)
        server.answer("POST", "/api/register", try .fixture("register-open-email.json", scenario: answers))
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])

        // No config: the form cannot be shown, and says why. Opened once the launch's request is refused,
        // so that opening it asks again.
        let createNew = app.buttons["Create a new account"]
        XCTAssertTrue(createNew.waitForExistence(timeout: 30))
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/config" } }, "the config was not asked for at launch")
        pause(1)
        reach(createNew, app)
        createNew.tap()
        let tryAgain = app.buttons["Try again"]
        let failed = tryAgain.waitForExistence(timeout: 10)
        snap("sign-up-no-config", after: 1)
        XCTAssertTrue(failed, "a failed config offered no Try again")
        XCTAssertTrue(app.staticTexts["The server is busy. Try again in a few seconds."].exists)
        XCTAssertFalse(app.buttons["Create account"].exists, "the form was shown with no config")
        XCTAssertFalse(app.buttons["apple-sign-in"].exists)

        server.answer("GET", "/api/config", try .fixture("config-open-mail.json", scenario: answers))
        reach(tryAgain, app)
        tryAgain.tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(app.secureTextFields["Password (8 or more characters)"].waitForExistence(timeout: 10), "the form did not open")
        snap("sign-up-open-larger-text", after: 1)
        XCTAssertFalse(app.textFields["signup-code"].exists, "open sign-up asks for an invite code")
        XCTAssertTrue(starting("Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used. It is used only", app).exists)

        reach(name, app)
        name.tap()
        typeAndWait("Kim", into: name)
        let password = app.secureTextFields["Password (8 or more characters)"]
        reach(password, app)
        password.tap()
        typeAndWait("longenough", into: password)
        // At this size the address is just under the keyboard's top edge, and a swipe scrolls further than
        // the page shows above the keyboard, so `reach` could go to and fro past it.
        closeKeyboard(app)
        // Spaces at either end, which an email field drops.
        replace(app.textFields["signup-email"], with: " kim@example.com ", app)
        tick("signup-adult", app)
        tick("signup-consent", app)
        let button = app.buttons["Create account"]
        reach(button, app)
        snap("sign-up-open-larger-text-2")
        let appleNote = app.staticTexts["After you continue with Apple, you will be asked for a name, and to tick two boxes."]
        XCTAssertTrue(appleNote.exists, "the line under Apple's button is not open sign-up's")
        button.tap()

        let linkSent = starting("A link is on its way to kim@example.com;", app)
        let made = linkSent.waitForExistence(timeout: 15)
        snap("sign-up-link-sent")
        XCTAssertTrue(made, "Today did not say where the link went")
        XCTAssertEqual(linkSent.label, "A link is on its way to kim@example.com; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder.")
        let sentBody = body(server.requests("POST", "/api/register").first)
        XCTAssertEqual(sentBody["email"] as? String, "kim@example.com")
        XCTAssertNil(sentBody["familyCode"], "open sign-up sent an invite code")
        XCTAssertEqual(sentBody["name"] as? String, "Kim")
        XCTAssertEqual(sentBody["adult"] as? Bool, true)
        XCTAssertEqual(sentBody["health_consent"] as? Bool, true)
        // The config at launch, perhaps again as the app became active, and when the form opened: each
        // refused. Then Try again.
        let asked = sent(server)
        XCTAssertGreaterThanOrEqual(asked.filter { $0 == "GET /api/config 503" }.count, 2, "opening the form did not ask for the config")
        XCTAssertEqual(asked.filter { $0 != "GET /api/config 503" }, ["GET /api/config 200", "POST /api/register 201", "GET /api/days/\(today) 200"])
    }

    /// "Sign in" with a field empty says which, under it, also with the cursor already there; nothing
    /// is sent.
    @MainActor
    func testSigningInWithAnEmptyFieldSaysSo() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-mail.json", scenario: answers))
        let app = launchApp(server)

        let signIn = app.buttons["Sign in"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 30))
        let name = app.textFields["Name"]
        name.tap()
        signIn.tap()
        XCTAssertTrue(app.staticTexts["Type your name."].waitForExistence(timeout: 10), "an empty name was not said")
        snap("sign-in-empty-name", after: 1)

        typeAndWait("Pat", into: name)
        XCTAssertFalse(app.staticTexts["Type your name."].exists, "it is still said once typed")
        reach(signIn, app)
        signIn.tap()
        XCTAssertTrue(app.staticTexts["Type your password."].waitForExistence(timeout: 10), "an empty password was not said")
        XCTAssertTrue(server.requests("POST", "/api/login").isEmpty, "it was sent")
    }

    // MARK: Helpers

    /// A text over 128 characters cannot be a query's identifier: a query that long throws.
    @MainActor
    private func starting(_ words: String, _ app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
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
    private func create(_ app: XCUIApplication) {
        let button = app.buttons["Create account"]
        reach(button, app)
        button.tap()
    }

    /// Puts the keyboard away by a drag down the page. In the page's margin: a drag that starts on a field
    /// with the cursor moves the cursor, and scrolls nothing.
    @MainActor
    private func closeKeyboard(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.95)))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "the keyboard did not close")
    }

    /// Empties a text field and types `text` in it.
    @MainActor
    private func replace(_ field: XCUIElement, with text: String, _ app: XCUIApplication) {
        reach(field, app)
        field.tap()
        let old = (field.value as? String) ?? ""
        replaceText(in: field, deleting: old.count, with: text)
    }

    /// Waits for the `answer`th answer to POST /api/register, then for these words under the form.
    @MainActor
    private func said(_ words: String, answer: Int, _ server: StubServer, _ app: XCUIApplication) -> Bool {
        let answered = waitFor {
            server.answered.filter { $0.method == "POST" && $0.target == "/api/register" }.count == answer
        }
        XCTAssertTrue(answered, "the sign-up was not sent \(answer) times")
        return app.staticTexts[words].waitForExistence(timeout: 10)
    }
}
