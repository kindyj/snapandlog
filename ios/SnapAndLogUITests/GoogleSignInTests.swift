import XCTest

/// Sign in with Google on the sign-in screen and "Finish signing up" (#351), on the real server's answers
/// kept in Fixtures/google-answers, with Google's page stood in for by `GoogleStandIn`
/// (`LaunchSetting.google`). The real page is checked only on a phone, through TestFlight (docs/ios.md).
final class GoogleSignInTests: ScreenshotTestCase {
    private let answers = "google-answers"
    /// The token in signin-known.json and signup-made.json.
    private let token = "a-made-up-token-for-the-ui-tests-000000000"
    /// The nonce in nonce.json, and its claim: SHA-256 in lower-case hex, as Node's
    /// `crypto.createHash("sha256")` makes it (server/google.js).
    private let nonce = "1797708399.Ad7EaYVAhyZXccqWskmWutbxk48KbETOW6-ptRfJNfo.F4mlSOYZPCgMWCoymoAsjbcipGRsSDTwrlvTLKSMIqI"
    private let claim = "a052e4be3b8eac6a4de0081e21ddd64f4b899230818a3013f85624cc9d90aa83"
    private let larger = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]

    /// The button, under Apple's and no smaller than Sign in. Google's page failing, then a sign-in the
    /// server could not check, each say so under it; then a known account signs in, as a password does,
    /// and Today asks with its token.
    @MainActor
    func testAKnownAccountSignsIn() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-google.json", scenario: answers))
        server.answer("POST", "/api/google/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer(
            "POST", "/api/google/signin",
            try .fixture("signin-failed.json", scenario: answers), try .fixture("signin-known.json", scenario: answers)
        )
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, environment: [LaunchSetting.google: "fail,pat"])

        let google = app.buttons["google-sign-in"]
        XCTAssertTrue(google.waitForExistence(timeout: 30), "the Google button is not on the sign-in screen")
        reach(google, app)
        snap("google-sign-in", after: 1)
        XCTAssertEqual(google.label, "Continue with Google")
        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.exists, "Apple's button went with Google's on")
        XCTAssertGreaterThan(google.frame.minY, apple.frame.maxY, "the Google button is not under Apple's")
        checkTheSize(google, app)

        // Google's page fails.
        google.tap()
        let failed = app.staticTexts["Sign in with Google did not finish. Try again."].waitForExistence(timeout: 10)
        XCTAssertTrue(failed, "a failed page said nothing")
        XCTAssertTrue(server.requests("POST", "/api/google/signin").isEmpty, "a failed page sent a sign-in")

        // The server cannot check it.
        reach(google, app)
        google.tap()
        let unchecked = app.staticTexts["That Google sign-in could not be checked. Sign in with Google again."].waitForExistence(timeout: 10)
        snap("google-sign-in-failed")
        XCTAssertTrue(unchecked, "the server's refusal was not said")
        XCTAssertFalse(app.staticTexts["Sign in with Google did not finish. Try again."].exists, "the earlier failure was still said")

        // Signed in.
        reach(google, app)
        google.tap()
        let signedIn = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("google-signed-in")
        XCTAssertTrue(signedIn, "the known account did not reach Today")

        XCTAssertEqual(sent(server), [
            "GET /api/config 200",
            "POST /api/google/nonce 200",
            "POST /api/google/nonce 200", "POST /api/google/signin 401",
            "POST /api/google/nonce 200", "POST /api/google/signin 200",
            "GET /api/days/\(today) 200",
        ])
        // Each try sends the nonce as it came and its claim inside the token, and nothing else.
        for request in server.requests("POST", "/api/google/signin") {
            let sent = body(request)
            XCTAssertEqual(sent["id_token"] as? String, "fake:pat:\(claim)")
            XCTAssertEqual(sent["nonce"] as? String, nonce)
            XCTAssertEqual(sent.count, 2, "more than the token and the nonce was sent")
            XCTAssertNil(request.header("Authorization"))
        }
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").first?.header("Authorization"), "Bearer \(token)")
    }

    /// A new Google account: closing Google's page says nothing; then "Finish signing up", with the name
    /// Google gave, the run-out sign-up started again from the button, an empty name held back as a
    /// browser holds it, and each refusal said in the server's words. Made, the account reaches Today.
    @MainActor
    func testANewAccountSignsUp() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-google.json", scenario: answers))
        server.answer("POST", "/api/google/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer("POST", "/api/google/signin", try .fixture("signin-needs-signup.json", scenario: answers))
        server.answer(
            "POST", "/api/google/signup",
            try .fixture("signup-expired.json", scenario: answers),
            try .fixture("signup-blank-name.json", scenario: answers),
            try .fixture("signup-no-adult.json", scenario: answers),
            try .fixture("signup-wrong-code.json", scenario: answers),
            try .fixture("signup-made.json", scenario: answers)
        )
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let app = launchApp(server, environment: [LaunchSetting.google: "cancel,pat"])

        let google = app.buttons["google-sign-in"]
        XCTAssertTrue(google.waitForExistence(timeout: 30))
        reach(google, app)

        // Closed: nothing said, nothing sent but the nonce.
        google.tap()
        XCTAssertTrue(waitFor { server.answered.count == 2 }, "no nonce was asked for")
        pause(1)
        snap("google-cancelled")
        XCTAssertTrue(google.isHittable)
        XCTAssertFalse(app.staticTexts["Sign in with Google did not finish. Try again."].exists, "closing the page said something")
        XCTAssertTrue(server.requests("POST", "/api/google/signin").isEmpty)

        // Finish signing up, with the name Google gave.
        google.tap()
        let name = app.textFields["signup-name"]
        let opened = name.waitForExistence(timeout: 10)
        snap("google-sign-up", after: 1)
        XCTAssertTrue(opened, "Finish signing up did not open")
        XCTAssertTrue(app.staticTexts["Finish signing up"].exists)
        XCTAssertTrue(app.staticTexts["You are signing up with your Google account (pat@example.com). A few more things and you are in."].exists)
        XCTAssertEqual(name.value as? String, "Pat")
        XCTAssertTrue(app.textFields["signup-code"].exists, "the invite code is not asked for")
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "a password is asked for")
        XCTAssertFalse(app.staticTexts[Self.nameOptional].exists, "a Google sign-up says the name may be left empty")
        let consent = checkBox("signup-consent", app)
        XCTAssertTrue(consent.label.hasPrefix("I agree that Snap and Log collects and keeps my health data"), "the consent is not the server's words")
        XCTAssertTrue(consent.label.hasSuffix("or by emailing privacy@snapandlog.com."), "the consent's words are cut short")

        // Someone who has an account with a password is told to link Google to it instead. A predicate: a
        // query of more than 128 characters throws.
        let existing = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Already have an account")).firstMatch
        reach(existing, app)
        snap("google-sign-up-existing-account")
        XCTAssertEqual(existing.label, "Already have an account with a password? This makes a new, empty account: go back, sign in with your name and password, and link Google in Settings instead.")
        XCTAssertLessThan(existing.frame.maxY, app.buttons["Back to sign-in"].frame.minY, "it is not above Back to sign-in")

        // The code typed; run out: back to sign-in, said under the button.
        reach(app.textFields["signup-code"], app)
        app.textFields["signup-code"].tap()
        typeAndWait("pancakes\n", into: app.textFields["signup-code"])
        create(app)
        let ranOut = app.staticTexts["That took too long. Sign in with Google again."].waitForExistence(timeout: 10)
        reach(google, app)
        snap("google-sign-up-ran-out")
        XCTAssertTrue(ranOut, "a run-out sign-up did not go back to sign-in with its words")

        // Again from the button: a new form.
        google.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 10), "Finish signing up did not open again")
        XCTAssertEqual(name.value as? String, "Pat")
        XCTAssertNotEqual(app.textFields["signup-code"].value as? String, "pancakes", "the form was not new")
        reach(app.textFields["signup-code"], app)
        app.textFields["signup-code"].tap()
        typeAndWait("pancakes", into: app.textFields["signup-code"])

        // The name emptied: nothing sent, the cursor in it, as a browser holds back an empty required field.
        reach(name, app)
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        replaceText(in: name, deleting: 3, with: "")
        create(app)
        pause(1)
        XCTAssertEqual(server.requests("POST", "/api/google/signup").count, 1, "an empty name was sent")

        // A name of a space: sent, and the server's words.
        XCTAssertTrue(waitForFocus(name), "the cursor did not go to the name")
        typeAndWait(" ", into: name)
        create(app)
        XCTAssertTrue(said("That name shows as blank. Use at least one letter, number, symbol or emoji.", answer: 2, server, app))
        snap("google-sign-up-blank-name")
        XCTAssertEqual(body(server.requests("POST", "/api/google/signup").last)["name"] as? String, " ")

        // A name, and neither box: the server's words for the first.
        reach(name, app)
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        replaceText(in: name, deleting: 1, with: "Pat Google")
        create(app)
        XCTAssertTrue(said("Tick the box to say you are 18 or older. Snap and Log is for adults only.", answer: 3, server, app))
        snap("google-sign-up-refused")
        let first = body(server.requests("POST", "/api/google/signup").last)
        XCTAssertEqual(first["name"] as? String, "Pat Google")
        XCTAssertEqual(first["adult"] as? Bool, false)
        XCTAssertEqual(first["health_consent"] as? Bool, false)
        XCTAssertEqual(first["familyCode"] as? String, "pancakes")
        XCTAssertEqual(first["consent_version"] as? String, "2026-12-22")
        XCTAssertEqual(first["signup_token"] as? String, "fWclnYnky4JGqH6jzIWGAddZmuOEAq6nzv7kBOOk0Ck")
        XCTAssertEqual(first.count, 6, "more than the form was sent")

        tick("signup-adult", app)
        tick("signup-consent", app)
        create(app)
        XCTAssertTrue(said("That invite code is not right.", answer: 4, server, app))
        let ticked = body(server.requests("POST", "/api/google/signup").last)
        XCTAssertEqual(ticked["adult"] as? Bool, true)
        XCTAssertEqual(ticked["health_consent"] as? Bool, true)

        create(app)
        let made = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        snap("google-signed-up")
        XCTAssertTrue(made, "the new account did not reach Today")
        XCTAssertEqual(server.requests("POST", "/api/google/signup").count, 5)
        XCTAssertEqual(server.requests("POST", "/api/google/signin").count, 2)
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").first?.header("Authorization"), "Bearer \(token)")
        XCTAssertTrue(server.requests.filter { $0.path != "/api/days/\(today)" }.allSatisfy { $0.header("Authorization") == nil })
    }

    /// "Create account" with the name emptied and the cursor already in it, the page scrolled down to
    /// the button: nothing is sent, and the screen says what is missing, under the name, where it can be
    /// seen.
    @MainActor
    func testAnEmptyNameSaysSo() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-google.json", scenario: answers))
        server.answer("POST", "/api/google/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer("POST", "/api/google/signin", try .fixture("signin-needs-signup.json", scenario: answers))
        let app = launchApp(server, environment: [LaunchSetting.google: "pat"])

        let google = app.buttons["google-sign-in"]
        XCTAssertTrue(google.waitForExistence(timeout: 30))
        reach(google, app)
        google.tap()
        let name = app.textFields["signup-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10), "Finish signing up did not open")
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        replaceText(in: name, deleting: 3, with: "")

        create(app)
        let words = app.staticTexts["Type a name."]
        let said = words.waitForExistence(timeout: 10)
        snap("google-sign-up-empty-name", after: 1)
        XCTAssertTrue(said, "an empty name was not said")
        XCTAssertTrue(waitFor { words.isHittable }, "the sentence is out of sight")
        XCTAssertTrue(server.requests("POST", "/api/google/signup").isEmpty, "an empty name was sent")

        // The name typed: the code, asked for while sign-up takes one, is next.
        typeAndWait("Pat", into: name)
        create(app)
        XCTAssertTrue(app.staticTexts["Type the invite code."].waitForExistence(timeout: 10), "an empty code was not said")
        XCTAssertTrue(server.requests("POST", "/api/google/signup").isEmpty, "an empty code was sent")
    }

    /// A server with Sign in with Google off for the app (`google_app` false, though the website has it):
    /// no Google button, Apple's still there.
    @MainActor
    func testWithGoogleOffForTheAppThereIsNoButton() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-no-google-app.json", scenario: answers))
        let app = launchApp(server, environment: [LaunchSetting.google: "pat"])

        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.waitForExistence(timeout: 30), "Apple's button is not there")
        snap("google-off", after: 1)
        XCTAssertFalse(app.buttons["google-sign-in"].exists, "the Google button shows with Google off for the app")
        XCTAssertEqual(sent(server), ["GET /api/config 200"])
    }

    /// Larger text, as an accessibility size: the sign-in screen, the button no smaller than Sign in;
    /// "Create a new account" with the line under both buttons; and "Finish signing up" read down to its
    /// button, then back. Every text on the way is drawn whole, and every control can be tapped.
    @MainActor
    func testLargerText() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/config", try .fixture("config-google.json", scenario: answers))
        server.answer("POST", "/api/google/nonce", try .fixture("nonce.json", scenario: answers))
        server.answer("POST", "/api/google/signin", try .fixture("signin-needs-signup.json", scenario: answers))
        let app = launchApp(server, environment: [LaunchSetting.google: "pat"], arguments: larger)

        let google = app.buttons["google-sign-in"]
        XCTAssertTrue(google.waitForExistence(timeout: 30))
        reach(google, app)
        snap("google-sign-in-larger-text", after: 1)
        checkTheSize(google, app)

        let createNew = app.buttons["Create a new account"]
        reach(createNew, app)
        checkWordsAreWhole(createNew, at: .accessibilityLarge, app)
        createNew.tap()
        let note = app.staticTexts["After you continue with Apple or Google, you will be asked for a name and the invite code, and to tick two boxes."]
        reach(note, app)
        snap("google-create-account-larger-text")
        checkWordsAreWhole(note, style: .footnote, at: .accessibilityLarge, app)
        XCTAssertTrue(app.buttons["apple-sign-in"].exists)

        reach(google, app)
        google.tap()
        XCTAssertTrue(app.textFields["signup-name"].waitForExistence(timeout: 10))
        snap("google-sign-up-larger-text", after: 1)
        let intro = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "You are signing up with your Google account")).firstMatch
        checkWordsAreWhole(intro, at: .accessibilityLarge, app)
        for id in ["signup-name", "signup-code"] { reach(app.textFields[id], app) }
        reach(checkBox("signup-adult", app), app)
        // The box and the gap beside the words, at the least.
        checkWordsAreWhole(checkBox("signup-adult", app), at: .accessibilityLarge, padding: 40, app)
        checkWordsAreWhole(checkBox("signup-consent", app), at: .accessibilityLarge, padding: 40, app)
        let create = app.buttons["Create account"]
        reach(create, app)
        snap("google-sign-up-larger-text-2")
        let existing = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Already have an account")).firstMatch
        checkWordsAreWhole(existing, at: .accessibilityLarge, app)
        let back = app.buttons["Back to sign-in"]
        reach(back, app)
        checkWordsAreWhole(back, at: .accessibilityLarge, app)
        back.tap()
        XCTAssertTrue(google.waitForExistence(timeout: 10), "Back to sign-in did not come back")
        XCTAssertFalse(app.staticTexts["That took too long. Sign in with Google again."].exists, "going back said something")
    }

    // MARK: Helpers

    /// Apple's line under the name, which a Google sign-up must not show: the server makes up no name for it.
    private static let nameOptional = "You can leave the name empty: the app then makes one up, which you can change in Settings."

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

    /// Waits for the `answer`th answer to POST /api/google/signup, then for these words under the form.
    @MainActor
    private func said(_ words: String, answer: Int, _ server: StubServer, _ app: XCUIApplication) -> Bool {
        let answered = waitFor {
            server.answered.filter { $0.method == "POST" && $0.target == "/api/google/signup" }.count == answer
        }
        XCTAssertTrue(answered, "the sign-up was not sent \(answer) times")
        return app.staticTexts[words].waitForExistence(timeout: 10)
    }

    /// The Google button no smaller than Sign in, in either direction, to a tenth of a point (a frame read
    /// through XCUITest carries rounding error; AppleSignInTests says more).
    @MainActor
    private func checkTheSize(_ google: XCUIElement, _ app: XCUIApplication) {
        func tenths(_ points: CGFloat) -> CGFloat { (points * 10).rounded() / 10 }
        let signIn = app.buttons["Sign in"].frame
        XCTAssertGreaterThanOrEqual(tenths(google.frame.height), tenths(signIn.height), "the Google button is smaller than Sign in")
        XCTAssertGreaterThanOrEqual(tenths(google.frame.width), tenths(signIn.width), "the Google button is narrower than Sign in")
    }
}
