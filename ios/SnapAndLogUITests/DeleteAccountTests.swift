import XCTest

/// Deleting the account from Settings (`DeleteAccountCard`, issue #51), on the real server's answers kept
/// in Fixtures/apple-answers and Fixtures/today-signed-in (Settings' AI estimates in
/// Fixtures/settings-answers), with Apple's sheet stood in for by `AppleStandIn`. Deleted, the app is on sign-in with the website's words, holding no token.
final class DeleteAccountTests: ScreenshotTestCase {
    private let answers = "apple-answers"
    private let token = "a-made-up-token-for-the-ui-tests"
    /// The nonce in delete-nonce.json, and its claim, as Node's `crypto.createHash("sha256")` makes it.
    private let nonce = "1796771736.oLirQ-kaQ_xUzveQAx3P_KomFdll61LmAN8oC69bz-c.-cTZ86VkucnIuJ8_DGwFBz9QTr7qcGc9aYnu3ql6SNs"
    private let claim = "9ca9de18f7b63a86dd72b3e40c6d6ec3a03728cfd591a6c3638b610ddfa1c98c"

    /// An account with Apple and no password: the question first, kept; Apple's sheet closed; a sign-in
    /// to another Apple account refused; then deleted, and on sign-in with no token.
    @MainActor
    func testAnAppleAccountIsDeletedAfterItsConfirmation() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-apple.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/delete/apple/nonce", try .fixture("delete-nonce.json", scenario: answers))
        server.answer(
            "POST", "/api/me/delete/apple",
            try .fixture("delete-wrong-account.json", scenario: answers), try .fixture("deleted-by-hand.json", scenario: answers)
        )
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.apple: "cancel,pat"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let delete = app.buttons["Delete my account…"]
        reach(delete, app)
        snap("settings-delete-apple", after: 1)
        XCTAssertTrue(app.staticTexts["Backup copies of the database still hold it for up to about 120 days. Then it is gone from those too."].exists)
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "an Apple account is asked for a password")

        // Asked first, and kept: nothing sent.
        delete.tap()
        let alert = app.alerts["Delete your account?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "deleting did not ask first")
        snap("delete-apple-question")
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "It cannot be undone.")).firstMatch.exists)
        alert.buttons["Keep my account"].tap()
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/me/delete/apple/nonce").isEmpty, "keeping the account sent something")

        // Apple's sheet closed: nothing said, nothing deleted.
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/me/delete/apple/nonce" } }, "no nonce was asked for")
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/me/delete/apple").isEmpty, "a closed sheet deleted")
        XCTAssertFalse(app.staticTexts["Sign in with Apple did not finish. Try again."].exists, "closing the sheet said something")

        // Another Apple account: refused, still signed in.
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        let refused = app.staticTexts["That is not the Apple account linked to this one. Nothing was deleted."].waitForExistence(timeout: 10)
        snap("delete-apple-refused")
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a refused deletion signed out")

        // Deleted.
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        let goodbye = app.staticTexts.matching(NSPredicate(format: "label == %@", goodbyeAppleByHand)).firstMatch.waitForExistence(timeout: 10)
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 1 }, "the sign-in screen did not ask for the config")
        snap("deleted-goodbye", after: 1)
        XCTAssertTrue(goodbye, "sign-in does not say the account was deleted, and how to take the app off the Apple Account")
        XCTAssertTrue(waitFor { app.buttons["apple-sign-in"].exists }, "the sign-in screen has no Apple button")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/delete/apple/nonce 200",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 403",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 200",
            "GET /api/config 200",
        ])
        for request in server.requests("POST", "/api/me/delete/apple") {
            let sent = body(request)
            XCTAssertEqual(sent["identity_token"] as? String, "fake:pat:\(claim)")
            XCTAssertEqual(sent["authorization_code"] as? String, "fake-code:pat")
            XCTAssertEqual(sent["nonce"] as? String, nonce)
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
        // The token is gone with the account: the sign-in screen asks without it.
        XCTAssertNil(server.requests("GET", "/api/config").first?.header("Authorization"), "the token was kept after the deletion")
    }

    /// An account the app took for Apple-only that has a password now (added on the website): the
    /// server's 409, the account asked for again, and the password's way; a wrong password, then deleted.
    @MainActor
    func testAPasswordAddedMeanwhileIsAskedFor() throws {
        let server = try startServer(answers, "today-signed-in", "settings-answers")
        let today = TodayTests.day(0)
        server.answer(
            "GET", "/api/me",
            try .fixture("me-apple.json", scenario: answers), try .fixture("GET api_me.json", scenario: "today-signed-in")
        )
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/delete/apple/nonce", try .fixture("delete-nonce.json", scenario: answers))
        server.answer("POST", "/api/me/delete/apple", try .fixture("delete-has-password.json", scenario: answers))
        server.answer(
            "DELETE", "/api/me",
            try .fixture("delete-wrong-password.json", scenario: answers), try .fixture("deleted.json", scenario: answers)
        )
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.apple: "pat"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let delete = app.buttons["Delete my account…"]
        reach(delete, app)
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        let told = app.staticTexts["This account has a password. Confirm with your password instead."].waitForExistence(timeout: 10)
        XCTAssertTrue(told, "the 409 was not said")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "the account was not asked for again")

        // Now the password's way: its second step in the card.
        reach(delete, app)
        delete.tap()
        // By its identifier: the name card above has a password field with the same label now.
        let password = app.secureTextFields["delete-password"]
        XCTAssertTrue(password.waitForExistence(timeout: 5), "the password is not asked for")
        // Empty: nothing sent, the cursor in it.
        let forGood = app.buttons["Delete everything for good"]
        reach(forGood, app)
        forGood.tap()
        XCTAssertTrue(app.staticTexts["Type your password."].waitForExistence(timeout: 5), "what is missing was not said")
        snap("settings-delete-empty", after: 1)
        XCTAssertTrue(waitForFocus(password), "the cursor did not go to the password")
        // Again with the cursor already there, which moves nothing: still said, and nothing sent.
        reach(forGood, app)
        forGood.tap()
        XCTAssertTrue(app.staticTexts["Type your password."].waitForExistence(timeout: 5), "it was not said again")
        pause(1)
        XCTAssertTrue(server.requests("DELETE", "/api/me").isEmpty, "an empty password was sent")
        typeAndWait("not-the-password", into: password)
        reach(forGood, app)
        forGood.tap()
        let wrong = app.staticTexts["Wrong password."].waitForExistence(timeout: 10)
        snap("delete-password-wrong", after: 1)
        XCTAssertTrue(wrong, "a wrong password was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a wrong password signed out")

        reach(forGood, app)
        forGood.tap()
        XCTAssertTrue(app.staticTexts["Your account was deleted, with everything in it."].waitForExistence(timeout: 10), "sign-in does not say the account was deleted")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 1 })

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 409", "GET /api/me 200",
            "DELETE /api/me 401", "DELETE /api/me 200",
            "GET /api/config 200",
        ])
        XCTAssertEqual(server.requests("DELETE", "/api/me").map { body($0)["password"] as? String }, ["not-the-password", "not-the-password"])
        XCTAssertNil(server.requests("GET", "/api/config").first?.header("Authorization"), "the token was kept after the deletion")
    }
}

/// What sign-in, or "Update the app", says after a deletion the server could not tell Apple about
/// (`AccountDeletion.goodbyeAppleByHand`). Looked for by a predicate: a query by subscript refuses over 128 characters.
let goodbyeAppleByHand = "Your account was deleted, with everything in it. To take Snap and Log off your Apple Account too, open the Settings app on your iPhone, tap your name, then Sign in with Apple, then Snap and Log, then Delete."
