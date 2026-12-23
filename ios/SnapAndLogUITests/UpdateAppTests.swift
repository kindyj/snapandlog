import XCTest

/// "Update the app" (`UpdateAppView`): the server answers as it answers an app older than its
/// MIN_APP_VERSION, 403 `app_too_old` to everything but signing out and deleting the account. Each way to
/// delete it, with its refusals, and Sign out. The answers are the server's own, in Fixtures/update-answers,
/// apple-answers and google-answers.
final class UpdateAppTests: ScreenshotTestCase {
    private let answers = "update-answers"
    private let apple = "apple-answers"
    private let google = "google-answers"
    private let token = "a-made-up-token-for-the-ui-tests"
    private let goodbye = "Your account was deleted, with everything in it."
    private let signedOut = "You are signed out on this phone."
    private let withPassword = "Delete with my password…"
    private let withApple = "Delete with Apple…"
    private let withGoogle = "Delete with Google…"

    /// A launch: the check of the token is refused, so the app does not know the account. A password: kept,
    /// left empty, wrong, then deleted, which this screen says itself.
    @MainActor
    func testAPasswordAccountIsDeleted() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("too-old.json", scenario: answers))
        server.answer(
            "DELETE", "/api/me",
            try .fixture("delete-wrong-password.json", scenario: apple), try .fixture("deleted.json", scenario: apple)
        )
        let app = launchApp(server, token: token)

        updateScreen(app)
        snap("update-app")
        XCTAssertTrue(app.buttons["Sign out"].exists)
        XCTAssertFalse(app.tabBars.firstMatch.exists, "the tabs show under an app too old")
        let choose = app.buttons[withPassword]
        reach(app.buttons[withGoogle], app)
        pause(1)
        snap("update-app-delete")
        XCTAssertTrue(choose.exists)
        XCTAssertTrue(app.buttons[withApple].exists)
        XCTAssertFalse(app.buttons["Delete my account…"].exists, "a known account's button shows")

        // The password's step, and back out of it.
        reach(choose, app)
        choose.tap()
        let password = app.secureTextFields["delete-password"]
        XCTAssertTrue(password.waitForExistence(timeout: 5), "the password is not asked for")
        let keep = app.buttons["Keep my account"]
        reach(keep, app)
        keep.tap()
        reach(choose, app)
        choose.tap()

        // Empty: nothing sent, the cursor in it.
        let forGood = app.buttons["Delete everything for good"]
        reach(forGood, app)
        forGood.tap()
        XCTAssertTrue(waitForFocus(password), "the cursor did not go to the password")
        XCTAssertTrue(server.requests("DELETE", "/api/me").isEmpty, "an empty password was sent")
        typeAndWait("not-the-password", into: password)
        reach(forGood, app)
        forGood.tap()
        let wrong = app.staticTexts["Wrong password."].waitForExistence(timeout: 10)
        pause(1)
        snap("update-app-wrong-password")
        XCTAssertTrue(wrong, "a wrong password was not said")
        XCTAssertTrue(app.buttons["Sign out"].exists, "a wrong password signed out")

        reach(forGood, app)
        forGood.tap()
        isDeleted(app)
        snap("update-app-deleted")

        XCTAssertEqual(sent(server), ["GET /api/me 403", "DELETE /api/me 401", "DELETE /api/me 200"])
        for request in server.requests("DELETE", "/api/me") {
            XCTAssertEqual(body(request)["password"] as? String, "not-the-password")
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
    }

    /// Apple: asked first, and kept; Apple's sheet closed; another Apple account refused; then deleted.
    @MainActor
    func testAnAppleAccountIsDeleted() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("too-old.json", scenario: answers))
        server.answer("POST", "/api/me/delete/apple/nonce", try .fixture("delete-nonce.json", scenario: apple))
        server.answer(
            "POST", "/api/me/delete/apple",
            try .fixture("delete-wrong-account.json", scenario: apple), try .fixture("deleted.json", scenario: apple)
        )
        let app = launchApp(server, token: token, environment: [LaunchSetting.apple: "cancel,pat"])

        updateScreen(app)
        let delete = app.buttons[withApple]
        reach(delete, app)
        delete.tap()
        let alert = app.alerts["Delete your account?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "deleting did not ask first")
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Apple then asks you to confirm it is you.")).firstMatch.exists)
        alert.buttons["Keep my account"].tap()
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/me/delete/apple/nonce").isEmpty, "keeping the account sent something")

        // Apple's sheet closed: nothing said, nothing deleted.
        confirm(delete, app)
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/me/delete/apple/nonce" } }, "no nonce was asked for")
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/me/delete/apple").isEmpty, "a closed sheet deleted")
        XCTAssertFalse(app.staticTexts["Sign in with Apple did not finish. Try again."].exists, "closing the sheet said something")

        confirm(delete, app)
        XCTAssertTrue(
            app.staticTexts["That is not the Apple account linked to this one. Nothing was deleted."].waitForExistence(timeout: 10),
            "the refusal was not said"
        )
        XCTAssertTrue(app.buttons["Sign out"].exists, "a refused deletion signed out")

        confirm(delete, app)
        isDeleted(app)
        XCTAssertEqual(sent(server), [
            "GET /api/me 403",
            "POST /api/me/delete/apple/nonce 200",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 403",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 200",
        ])
    }

    /// Google: Google's page failing, a sign-in the server could not check and another Google account, each
    /// refused; then deleted.
    @MainActor
    func testAGoogleAccountIsDeleted() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("too-old.json", scenario: answers))
        server.answer("POST", "/api/me/delete/google/nonce", try .fixture("delete-nonce.json", scenario: google))
        server.answer(
            "POST", "/api/me/delete/google",
            try .fixture("delete-failed.json", scenario: google),
            try .fixture("delete-wrong-account.json", scenario: google),
            try .fixture("deleted.json", scenario: google)
        )
        let app = launchApp(server, token: token, environment: [LaunchSetting.google: "fail,pat"])

        updateScreen(app)
        let delete = app.buttons[withGoogle]
        reach(delete, app)
        delete.tap()
        let alert = app.alerts["Delete your account?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "deleting did not ask first")
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Google then asks you to confirm it is you.")).firstMatch.exists)
        alert.buttons["Delete"].tap()
        XCTAssertTrue(app.staticTexts["Sign in with Google did not finish. Try again."].waitForExistence(timeout: 10), "a failed page said nothing")

        for refusal in [
            "That Google sign-in could not be checked. Sign in with Google again.",
            "That is not the Google account linked to this one. Nothing was deleted.",
        ] {
            confirm(delete, app)
            XCTAssertTrue(app.staticTexts[refusal].waitForExistence(timeout: 10), "not said: \(refusal)")
            XCTAssertTrue(app.buttons["Sign out"].exists, "a refused deletion signed out")
        }

        confirm(delete, app)
        isDeleted(app)
        XCTAssertEqual(sent(server), [
            "GET /api/me 403",
            "POST /api/me/delete/google/nonce 200",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 401",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 403",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 200",
        ])
    }

    /// The version refused while the app is open: the account is known, so its one way is offered. A
    /// password added meanwhile is the server's 409, and the app, which cannot ask for the account again,
    /// offers every way. Then Sign out.
    @MainActor
    func testAKnownAccountThatChangedIsOfferedEveryWayAndCanSignOut() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-apple.json", scenario: apple))
        server.answer("GET", "/api/days/\(today)", try .fixture("too-old.json", scenario: answers))
        server.answer("POST", "/api/me/delete/apple/nonce", try .fixture("delete-nonce.json", scenario: apple))
        server.answer("POST", "/api/me/delete/apple", try .fixture("delete-has-password.json", scenario: apple))
        server.answer("POST", "/api/logout", try .fixture("signed-out.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.apple: "pat"])

        updateScreen(app)
        let delete = app.buttons["Delete my account…"]
        reach(delete, app)
        XCTAssertFalse(app.buttons[withPassword].exists, "a known account is offered every way")
        confirm(delete, app)
        let told = app.staticTexts["This account has a password. Confirm with your password instead."].waitForExistence(timeout: 10)
        let offered = app.buttons[withPassword].waitForExistence(timeout: 5)
        reach(app.buttons[withPassword], app)
        snap("update-app-has-password")
        XCTAssertTrue(told, "the 409 was not said")
        XCTAssertTrue(offered, "the password's way is not offered")

        let signOut = app.buttons["Sign out"]
        reach(signOut, app)
        signOut.tap()
        XCTAssertTrue(app.staticTexts[signedOut].waitForExistence(timeout: 10), "the screen does not say it signed out")
        XCTAssertTrue(waitFor { server.requests("POST", "/api/logout").count == 1 }, "the server was not told")
        pause(1)
        snap("update-app-signed-out")
        XCTAssertFalse(signOut.exists)
        XCTAssertFalse(app.buttons[withPassword].exists, "deleting is offered with no one signed in")
        XCTAssertEqual(server.requests("POST", "/api/logout").first?.header("Authorization"), "Bearer \(token)")
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 403",
            "POST /api/me/delete/apple/nonce 200", "POST /api/me/delete/apple 409",
            "POST /api/logout 200",
        ])
    }

    /// The session had ended: the screen says the phone is signed out, never that the account was deleted.
    @MainActor
    func testASessionFoundOverDoesNotLookLikeADeletion() throws {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("too-old.json", scenario: answers))
        server.answer("POST", "/api/me/delete/apple/nonce", try .fixture("please-sign-in.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.apple: "pat"])

        updateScreen(app)
        confirm(app.buttons[withApple], app)
        XCTAssertTrue(app.staticTexts[signedOut].waitForExistence(timeout: 10), "the screen does not say it is signed out")
        XCTAssertFalse(app.staticTexts[goodbye].exists, "an account not deleted is said to be")
        XCTAssertFalse(app.buttons[withApple].exists)
        XCTAssertEqual(sent(server), ["GET /api/me 403", "POST /api/me/delete/apple/nonce 401"])
    }

    // MARK: - Helpers

    @MainActor
    private func updateScreen(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Update the app"].waitForExistence(timeout: 30), "\"Update the app\" is not up")
        XCTAssertTrue(app.staticTexts["This version of the app is too old. Update Snap and Log to keep using it."].exists)
    }

    /// Taps `button`, then Delete in the question it asks.
    @MainActor
    private func confirm(_ button: XCUIElement, _ app: XCUIApplication) {
        reach(button, app)
        button.tap()
        let delete = app.alerts["Delete your account?"].buttons["Delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "deleting did not ask first")
        delete.tap()
    }

    /// Deleted: said on this screen, which stays up, with nobody signed in.
    @MainActor
    private func isDeleted(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts[goodbye].waitForExistence(timeout: 10), "the screen does not say the account was deleted")
        XCTAssertTrue(app.staticTexts["Update the app"].exists)
        XCTAssertFalse(app.buttons["Sign out"].exists, "Sign out shows with no one signed in")
        XCTAssertFalse(app.staticTexts[signedOut].exists)
    }
}
