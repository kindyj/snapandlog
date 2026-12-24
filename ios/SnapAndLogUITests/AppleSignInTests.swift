import XCTest

/// Sign in with Apple on the sign-in screen and "Finish signing up" (issue #51), on the real server's
/// answers kept in Fixtures/apple-answers, with Apple's sheet stood in for by `AppleStandIn`
/// (`LaunchSetting.apple`). The real sheet is checked only on a phone, through TestFlight (docs/ios.md).
final class AppleSignInTests: ScreenshotTestCase {
    private let answers = "apple-answers"
    /// The token in signin-known.json and signup-made.json.
    private let token = "a-made-up-token-for-the-ui-tests-000000000"
    /// The nonce in nonce.json, and its claim: SHA-256 in lower-case hex, as Node's
    /// `crypto.createHash("sha256")` makes it (`nonceClaim` in server/apple.js).
    private let nonce = "1796771736.vhpGPlAthwrt6hYU8tk9WSaiooXJA7-eqquT4WKhMIw.dQhGWiYxKDMyoOErgiZjxFiEGDwAclLvBqJk5-H7yBE"
    private let claim = "668286bd99cd5ef6f0ae8b5f6e24cc3cdc53ffc7b0700d4be5f634b42de81350"
    private let larger = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]

    /// The button, on a 402-point-wide iPhone at the default text size: no scrolling to reach it, and no
    /// smaller than Sign in. Apple's sheet failing, then a sign-in the server could not check, each say
    /// so; then a known account signs in, as a password does, and Today asks with its token.
    @MainActor
    func testAKnownAccountSignsIn() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: answers))
        server.answer("POST", "/api/apple/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer(
            "POST", "/api/apple/signin",
            try .fixture("signin-failed.json", scenario: answers), try .fixture("signin-known.json", scenario: answers)
        )
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, environment: [LaunchSetting.apple: "fail,pat"])

        let apple = app.buttons["apple-sign-in"]
        let shown = apple.waitForExistence(timeout: 30)
        snap("apple-sign-in", after: 1)
        XCTAssertTrue(shown, "the Apple button is not on the sign-in screen")
        XCTAssertTrue(waitFor { apple.isHittable }, "the Apple button cannot be reached without scrolling")
        XCTAssertLessThanOrEqual(apple.frame.maxY, app.windows.firstMatch.frame.maxY)
        checkTheSize(apple, app)
        XCTAssertTrue(app.buttons["Create a new account"].exists, "there is no way to make an account with a password")
        XCTAssertNil(server.requests("GET", "/api/config").first?.header("Authorization"), "the config was asked for with a token")

        // Apple's sheet fails.
        apple.tap()
        let failed = app.staticTexts["Sign in with Apple did not finish. Try again."].waitForExistence(timeout: 10)
        XCTAssertTrue(failed, "a failed sheet said nothing")
        XCTAssertTrue(server.requests("POST", "/api/apple/signin").isEmpty, "a failed sheet sent a sign-in")

        // The server cannot check it.
        apple.tap()
        let unchecked = app.staticTexts["That Apple sign-in could not be checked. Sign in with Apple again."].waitForExistence(timeout: 10)
        snap("apple-sign-in-failed")
        XCTAssertTrue(unchecked, "the server's refusal was not said")
        XCTAssertFalse(app.staticTexts["Sign in with Apple did not finish. Try again."].exists, "the earlier failure was still said")

        // Signed in.
        apple.tap()
        let signedIn = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("apple-signed-in")
        XCTAssertTrue(signedIn, "the known account did not reach Today")

        XCTAssertEqual(sent(server), [
            "GET /api/config 200",
            "POST /api/apple/nonce 200",
            "POST /api/apple/nonce 200", "POST /api/apple/signin 401",
            "POST /api/apple/nonce 200", "POST /api/apple/signin 200",
            "GET /api/days/\(today) 200",
        ])
        // Each try sends the nonce as it came and its claim inside the token; no name, as none was given.
        for request in server.requests("POST", "/api/apple/signin") {
            let sent = body(request)
            XCTAssertEqual(sent["identity_token"] as? String, "fake:pat:\(claim)")
            XCTAssertEqual(sent["authorization_code"] as? String, "fake-code:pat")
            XCTAssertEqual(sent["nonce"] as? String, nonce)
            XCTAssertNil(sent["name"], "a name was sent though Apple gave none")
            XCTAssertNil(request.header("Authorization"))
        }
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").first?.header("Authorization"), "Bearer \(token)")
    }

    /// A new Apple account: closing Apple's sheet says nothing; then "Finish signing up", with the name
    /// Apple gave and the run-out sign-up started again from the button; no box ticked and a name taken, each said in
    /// the server's words; and a changed wording shown with its box unticked. The other refusals are only
    /// words, tested in SnapLogCore (AppleSignInTests). Made, the account reaches Today.
    @MainActor
    func testANewAccountSignsUp() throws {
        let server = try startServer(answers)
        let newWording = try StubAnswer.newConsent()
        server.answer(
            "GET", "/api/config",
            try .fixture("config-apple.json", scenario: answers), try .fixture("config-apple.json", scenario: answers), newWording
        )
        server.answer("POST", "/api/apple/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer("POST", "/api/apple/signin", try .fixture("signin-needs-signup.json", scenario: answers))
        server.answer(
            "POST", "/api/apple/signup",
            try .fixture("signup-expired.json", scenario: answers),
            try .fixture("signup-no-adult.json", scenario: answers),
            try .fixture("signup-name-taken.json", scenario: answers),
            try .fixture("signup-old-consent.json", scenario: answers),
            try .fixture("signup-no-consent.json", scenario: answers),
            try .fixture("signup-made.json", scenario: answers)
        )
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, environment: [LaunchSetting.apple: "cancel,pat", LaunchSetting.appleName: "  Pat  "])

        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.waitForExistence(timeout: 30))

        // Closed: nothing said, nothing sent but the nonce.
        apple.tap()
        XCTAssertTrue(waitFor { server.answered.count == 2 }, "no nonce was asked for")
        pause(1)
        snap("apple-cancelled")
        XCTAssertTrue(apple.isHittable)
        XCTAssertFalse(app.staticTexts["Sign in with Apple did not finish. Try again."].exists, "closing the sheet said something")
        XCTAssertTrue(server.requests("POST", "/api/apple/signin").isEmpty)

        // Finish signing up, with the name Apple gave, trimmed.
        apple.tap()
        let name = app.textFields["signup-name"]
        let opened = name.waitForExistence(timeout: 10)
        snap("apple-sign-up", after: 1)
        XCTAssertTrue(opened, "Finish signing up did not open")
        XCTAssertTrue(app.staticTexts["Finish signing up"].exists)
        XCTAssertTrue(app.staticTexts["You are signing up with your Apple account (pat@privaterelay.example). A few more things and you are in."].exists)
        XCTAssertEqual(name.value as? String, "Pat")
        XCTAssertTrue(app.textFields["signup-code"].exists, "the invite code is not asked for")
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "a password is asked for")
        let consent = checkBox("signup-consent", app)
        XCTAssertTrue(consent.label.hasPrefix("I agree that Snap and Log collects and keeps my health data"), "the consent is not the server's words")
        XCTAssertTrue(consent.label.hasSuffix("or by emailing privacy@snapandlog.com."), "the consent's words are cut short")
        XCTAssertEqual(body(server.requests("POST", "/api/apple/signin").first)["name"] as? String, "Pat")

        // Someone who has an account with a password is told to go back to it, above "Back to sign-in".
        // A predicate: a query of more than 128 characters throws.
        let existing = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Already have an account")).firstMatch
        reach(existing, app)
        snap("apple-sign-up-existing-account")
        XCTAssertEqual(existing.label, "Already have an account with a password? This makes a new, empty account: go back and sign in with your name and password instead.")
        XCTAssertLessThan(existing.frame.maxY, app.buttons["Back to sign-in"].frame.minY, "it is not above Back to sign-in")

        // The code typed; run out: back to sign-in, said under the button.
        reach(app.textFields["signup-code"], app)
        app.textFields["signup-code"].tap()
        typeAndWait("pancakes\n", into: app.textFields["signup-code"])
        create(app)
        let ranOut = app.staticTexts["That took too long. Sign in with Apple again."].waitForExistence(timeout: 10)
        snap("apple-sign-up-ran-out")
        XCTAssertTrue(ranOut, "a run-out sign-up did not go back to sign-in with its words")
        XCTAssertTrue(apple.exists)

        // Again from the button. Apple gives no name this time; the one it gave is sent again.
        apple.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 10), "Finish signing up did not open again")
        XCTAssertEqual(body(server.requests("POST", "/api/apple/signin").last)["name"] as? String, "Pat")
        XCTAssertEqual(name.value as? String, "Pat")
        XCTAssertNotEqual(app.textFields["signup-code"].value as? String, "pancakes", "the form was not new")

        // An empty code: nothing sent, said under it, the cursor in it.
        create(app)
        XCTAssertTrue(app.staticTexts["Type the invite code."].waitForExistence(timeout: 10), "an empty code was not said")
        snap("apple-sign-up-empty-code", after: 1)
        pause(1)
        XCTAssertEqual(server.requests("POST", "/api/apple/signup").count, 1, "an empty code was sent")
        XCTAssertTrue(waitForFocus(app.textFields["signup-code"]), "the cursor did not go to the code")
        typeAndWait("pancakes\n", into: app.textFields["signup-code"])

        // Neither box: the server's words for the first.
        create(app)
        XCTAssertTrue(said("Tick the box to say you are 18 or older. Snap and Log is for adults only.", answer: 2, server, app))
        snap("apple-sign-up-refused")
        let first = body(server.requests("POST", "/api/apple/signup").last)
        XCTAssertEqual(first["adult"] as? Bool, false)
        XCTAssertEqual(first["health_consent"] as? Bool, false)
        XCTAssertEqual(first["familyCode"] as? String, "pancakes")
        XCTAssertEqual(first["consent_version"] as? String, "2026-12-22")
        XCTAssertEqual(first["signup_token"] as? String, "AvClkjiyuJj19i1BPuqD371Tw65oGB22eaWLvYLjb-o")
        XCTAssertEqual(first["name"] as? String, "Pat")

        // Both ticked. A name taken: the wording is checked again and is the same, so the box stays ticked.
        tick("signup-adult", app)
        tick("signup-consent", app)
        create(app)
        XCTAssertTrue(said("That name is taken.", answer: 3, server, app))
        let ticked = body(server.requests("POST", "/api/apple/signup").last)
        XCTAssertEqual(ticked["adult"] as? Bool, true)
        XCTAssertEqual(ticked["health_consent"] as? Bool, true)
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 2 }, "the wording was not checked again")
        pause(1)
        create(app)
        // The wording changed: its new words, the box to tick again, and the app's own sentence in place of
        // the server's, which says to reload the page.
        XCTAssertTrue(said("The wording of the health data consent has changed since this screen opened. Read it again, and tick the box if you agree.", answer: 4, server, app))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 3 }, "the wording was not checked again")
        XCTAssertTrue(waitFor { self.checkBox("signup-consent", app).label.hasPrefix("I agree to a new wording") }, "the new wording is not shown")
        snap("apple-sign-up-new-wording")
        create(app)
        XCTAssertTrue(said("Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it.", answer: 5, server, app))
        let unticked = body(server.requests("POST", "/api/apple/signup").last)
        XCTAssertEqual(unticked["health_consent"] as? Bool, false, "the box was not unticked for the new wording")
        XCTAssertEqual(unticked["consent_version"] as? String, "2026-12-09")

        tick("signup-consent", app)
        create(app)
        let made = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("apple-signed-up")
        XCTAssertTrue(made, "the new account did not reach Today")
        let last = body(server.requests("POST", "/api/apple/signup").last)
        XCTAssertEqual(last["consent_version"] as? String, "2026-12-09", "the new wording's version was not sent")
        XCTAssertEqual(last["health_consent"] as? Bool, true)
        XCTAssertEqual(server.requests("POST", "/api/apple/signup").count, 6)
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").first?.header("Authorization"), "Bearer \(token)")
        XCTAssertTrue(server.requests.filter { $0.path != "/api/days/\(today)" }.allSatisfy { $0.header("Authorization") == nil })
    }

    /// A server without Sign in with Apple: no button, and still a way to make an account with a password.
    /// No email either, so no "Forgot password?".
    @MainActor
    func testWithAppleOffThereIsNoButton() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-no-apple.json", scenario: answers))
        let app = launchApp(server, environment: [LaunchSetting.apple: "pat"])

        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 30))
        XCTAssertTrue(waitFor { server.answered.count == 1 }, "the config was not asked for")
        pause(1)
        snap("apple-off")
        XCTAssertFalse(app.buttons["apple-sign-in"].exists, "the Apple button shows with Apple off")
        XCTAssertFalse(app.staticTexts["or"].exists)
        XCTAssertTrue(app.buttons["Create a new account"].exists, "there is no way to make an account with a password")
        XCTAssertFalse(app.buttons["Forgot password?"].exists, "Forgot password? shows on a server that sends no email")
        XCTAssertEqual(sent(server), ["GET /api/config 200"])
    }

    /// Larger text, as an accessibility size: the sign-in screen, the button no smaller than Sign in, and
    /// "Finish signing up" with open sign-up (no invite code), read down to its button. Every text on the way
    /// is drawn whole, and every control can be tapped.
    @MainActor
    func testLargerText() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-open.json", scenario: answers))
        server.answer("POST", "/api/apple/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer("POST", "/api/apple/signin", try .fixture("signin-needs-signup.json", scenario: answers))
        let app = launchApp(server, environment: [LaunchSetting.apple: "pat"], arguments: larger)

        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.waitForExistence(timeout: 30))
        snap("apple-sign-in-larger-text", after: 1)
        reach(apple, app)
        snap("apple-sign-in-larger-text-2")
        checkTheSize(apple, app)
        let createNew = app.buttons["Create a new account"]
        reach(createNew, app)
        checkWordsAreWhole(createNew, at: .accessibilityLarge, app)

        reach(apple, app)
        apple.tap()
        XCTAssertTrue(app.textFields["signup-name"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.textFields["signup-code"].exists, "open sign-up asks for an invite code")
        snap("apple-sign-up-larger-text", after: 1)
        let intro = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "You are signing up with your Apple account")).firstMatch
        checkWordsAreWhole(intro, at: .accessibilityLarge, app)
        reach(app.textFields["signup-name"], app)
        let optional = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "You can leave the name empty")).firstMatch
        checkWordsAreWhole(optional, style: .footnote, at: .accessibilityLarge, app)
        reach(checkBox("signup-adult", app), app)
        // The box and the gap beside the words, at the least.
        checkWordsAreWhole(checkBox("signup-adult", app), at: .accessibilityLarge, padding: 40, app)
        checkWordsAreWhole(checkBox("signup-consent", app), at: .accessibilityLarge, padding: 40, app)
        let create = app.buttons["Create account"]
        reach(create, app)
        snap("apple-sign-up-larger-text-2")
        let existing = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Already have an account")).firstMatch
        checkWordsAreWhole(existing, at: .accessibilityLarge, app)
        let back = app.buttons["Back to sign-in"]
        reach(back, app)
        checkWordsAreWhole(back, at: .accessibilityLarge, app)
        back.tap()
        XCTAssertTrue(apple.waitForExistence(timeout: 10), "Back to sign-in did not come back")
        XCTAssertFalse(app.staticTexts["That took too long. Sign in with Apple again."].exists, "going back said something")
    }

    // MARK: Helpers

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

    /// Waits for the `answer`th answer to POST /api/apple/signup, then for these words under the form.
    @MainActor
    private func said(_ words: String, answer: Int, _ server: StubServer, _ app: XCUIApplication) -> Bool {
        let answered = waitFor {
            server.answered.filter { $0.method == "POST" && $0.target == "/api/apple/signup" }.count == answer
        }
        XCTAssertTrue(answered, "the sign-up was not sent \(answer) times")
        return app.staticTexts[words].waitForExistence(timeout: 10)
    }

    /// The Apple button no smaller than Sign in, in either direction. A frame read through XCUITest
    /// carries rounding error (46 points came back as 45.99999999999994), so each is compared to a tenth
    /// of a point: finer than a pixel, which is a third of a point on these phones.
    @MainActor
    private func checkTheSize(_ apple: XCUIElement, _ app: XCUIApplication) {
        func tenths(_ points: CGFloat) -> CGFloat { (points * 10).rounded() / 10 }
        let signIn = app.buttons["Sign in"].frame
        XCTAssertGreaterThanOrEqual(tenths(apple.frame.height), tenths(signIn.height), "the Apple button is smaller than Sign in")
        XCTAssertGreaterThanOrEqual(tenths(apple.frame.width), tenths(signIn.width), "the Apple button is narrower than Sign in")
    }
}
