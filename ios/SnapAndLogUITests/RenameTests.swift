import XCTest

/// A name left empty at an Apple sign-up, and changing the account's name in Settings (`RenameCard`,
/// #336), on the real server's answers kept in Fixtures/rename-answers (with the config, the nonce and
/// the day from apple-answers and today-answers), and Apple's sheet stood in for by `AppleStandIn`.
final class RenameTests: ScreenshotTestCase {
    private let answers = "rename-answers"
    /// The token in signup-made-up.json.
    private let token = "a-made-up-token-for-the-ui-tests-000000000"

    /// Apple gives no name (the person has signed in to the app before): "Finish signing up" says the
    /// name may be left empty and goes on without one; the server's made-up name is the account's. In
    /// Settings, with no password to ask for: an empty name sends nothing, a name taken is said in the
    /// server's words, and a free one is the account's from then on.
    @MainActor
    func testAnEmptyNameIsMadeUpAndChangedInSettings() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/config", try .fixture("config-open.json", scenario: "apple-answers"))
        server.answer("POST", "/api/apple/nonce", try .fixture("nonce.json", scenario: "apple-answers"))
        server.answer("POST", "/api/apple/signin", try .fixture("signin-no-name.json", scenario: answers))
        server.answer("POST", "/api/apple/signup", try .fixture("signup-made-up.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "PUT", "/api/me/name",
            try .fixture("rename-taken.json", scenario: answers), try .fixture("renamed-apple.json", scenario: answers)
        )
        let app = launchApp(server, environment: [LaunchSetting.apple: "sam"])

        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.waitForExistence(timeout: 30))
        apple.tap()
        let name = app.textFields["signup-name"]
        let opened = name.waitForExistence(timeout: 10)
        pause(1)
        snap("apple-sign-up-no-name")
        XCTAssertTrue(opened, "Finish signing up did not open")
        XCTAssertTrue(app.staticTexts["You can leave the name empty: the app then makes one up, which you can change in Settings."].exists)
        XCTAssertNil(body(server.requests("POST", "/api/apple/signin").first)["name"], "a name was sent though Apple gave none")

        // The name left empty: the boxes ticked, and the account is made.
        tick("signup-adult", app)
        tick("signup-consent", app)
        let create = app.buttons["Create account"]
        reach(create, app)
        create.tap()
        let made = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 15)
        XCTAssertTrue(made, "an empty name held up the sign-up")
        XCTAssertEqual(body(server.requests("POST", "/api/apple/signup").first)["name"] as? String, "")

        // Settings: the made-up name, and no password asked for.
        app.tabBars.buttons["Settings"].tap()
        let current = app.staticTexts["rename-current"]
        XCTAssertTrue(current.waitForExistence(timeout: 10), "Settings shows no name card")
        pause(1)
        snap("settings-rename-apple")
        XCTAssertEqual(current.label, "Member 4821")
        XCTAssertTrue(app.staticTexts["Signed in as Member 4821"].exists)
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "an account with no password is asked for one")

        // An empty name: nothing sent, the cursor in it.
        let change = app.buttons["Change the name"]
        reach(change, app)
        change.tap()
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/me/name").isEmpty, "an empty name was sent")

        // A name taken: the server's words, and the account's name as it was.
        XCTAssertTrue(waitForFocus(app.textFields["rename-name"]), "the cursor did not go to the name")
        app.typeText("Bob\n")
        let taken = app.staticTexts["That name is taken."].waitForExistence(timeout: 10)
        snap("settings-rename-taken")
        XCTAssertTrue(taken, "a name taken was not said")
        XCTAssertEqual(current.label, "Member 4821")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a refusal signed out")

        // What was typed stays, to be changed.
        let field = app.textFields["rename-name"]
        XCTAssertEqual(field.value as? String, "Bob")
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "Sam Lee\n")
        let renamed = app.staticTexts["Your name is now Sam Lee."].waitForExistence(timeout: 10)
        pause(1)
        snap("settings-renamed")
        XCTAssertTrue(renamed, "the new name was not said")
        XCTAssertTrue(app.staticTexts["Signed in as Sam Lee"].exists, "Settings still shows the old name")
        XCTAssertEqual(current.label, "Sam Lee")
        XCTAssertFalse(app.staticTexts["That name is taken."].exists, "the refusal was still said")

        XCTAssertEqual(sent(server), [
            "GET /api/config 200",
            "POST /api/apple/nonce 200", "POST /api/apple/signin 200",
            "POST /api/apple/signup 201",
            "GET /api/days/\(today) 200",
            "PUT /api/me/name 409", "PUT /api/me/name 200",
        ])
        for (request, typed) in zip(server.requests("PUT", "/api/me/name"), ["Bob", "Sam Lee"]) {
            XCTAssertEqual(body(request).count, 1, "more than the name was sent")
            XCTAssertEqual(body(request)["name"] as? String, typed)
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
    }

    /// An account with a password: the card says the name is what it signs in with, and asks for the
    /// password. None given sends nothing; a wrong one is said and ends nothing; then the name is changed.
    @MainActor
    func testAPasswordAccountConfirmsWithItsPassword() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-password.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "PUT", "/api/me/name",
            try .fixture("rename-wrong-password.json", scenario: answers), try .fixture("renamed-password.json", scenario: answers)
        )
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let current = app.staticTexts["rename-current"]
        XCTAssertTrue(current.waitForExistence(timeout: 10), "Settings shows no name card")
        pause(1)
        snap("settings-rename-password")
        XCTAssertEqual(current.label, "Sam: you sign in with it and your password.")
        XCTAssertTrue(app.secureTextFields["rename-password"].exists, "the password is not asked for")

        // The name, then Next to the password; an empty password sends nothing.
        let field = app.textFields["rename-name"]
        reach(field, app)
        field.tap()
        app.typeText("Sammy\n")
        let password = app.secureTextFields["rename-password"]
        XCTAssertTrue(waitForFocus(password), "Next did not go to the password")
        app.typeText("\n")
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/me/name").isEmpty, "the name was sent without the password")

        // A wrong password: said, and still signed in.
        XCTAssertTrue(waitForFocus(password), "the cursor did not stay in the empty password")
        app.typeText("not-the-password\n")
        let wrong = app.staticTexts["Wrong password."].waitForExistence(timeout: 10)
        pause(1)
        snap("settings-rename-wrong-password")
        XCTAssertTrue(wrong, "a wrong password was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a wrong password signed out")
        XCTAssertEqual(current.label, "Sam: you sign in with it and your password.")

        // Again: changed, and the card says to sign in with it.
        let change = app.buttons["Change the name"]
        reach(change, app)
        change.tap()
        let done = app.staticTexts["Your name is now Sammy. Sign in with it from now on."].waitForExistence(timeout: 10)
        pause(1)
        snap("settings-renamed-password")
        XCTAssertTrue(done, "the new name was not said")
        XCTAssertTrue(app.staticTexts["Signed in as Sammy"].exists, "Settings still shows the old name")
        XCTAssertFalse(app.staticTexts["Wrong password."].exists, "the refusal was still said")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "PUT /api/me/name 401", "PUT /api/me/name 200",
        ])
        for request in server.requests("PUT", "/api/me/name") {
            XCTAssertEqual(body(request)["name"] as? String, "Sammy")
            XCTAssertEqual(body(request)["password"] as? String, "not-the-password")
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
    }

    // MARK: Helpers

    @MainActor
    private func tick(_ id: String, _ app: XCUIApplication) {
        let box = app.descendants(matching: .any).matching(identifier: id).firstMatch
        reach(box, app)
        box.tap()
    }
}
