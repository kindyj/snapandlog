import XCTest

/// Settings' "Signing in" card (`SigningInCard`, #351): linking a Google account, unlinking it, and
/// deleting an account that only Google opens, on the real server's answers kept in
/// Fixtures/google-answers, with Google's page stood in for by `GoogleStandIn` (`LaunchSetting.google`).
/// Settings asks for nothing but its AI estimates when it appears (GET /api/usage, from
/// Fixtures/settings-answers).
final class GoogleSettingsTests: ScreenshotTestCase {
    private let answers = "google-answers"
    private let token = "a-made-up-token-for-the-ui-tests"
    /// The nonces in link-nonce.json and delete-nonce.json, and their claims, as Node's
    /// `crypto.createHash("sha256")` makes them.
    private let linkNonce = "1797708399.3rJO5-xdLoosk0YtwIMnaBu8BUjXLotk11mj97eef0w.1vNr6m46iZXcZXRqc0OT0aFo8kusq4o762QkxxjWk6Q"
    private let linkClaim = "3eda15447acaf6534b9544f736118d400670d8bb6ba189ab3424e3082cd60700"
    private let deleteNonce = "1797708399.WdBB6NPx2GNPwzwkSNtVRnHFTNP9xdteWTeE8g1-8oA.yFaFerjbiz4HIstbVOpeIFCd3I_StfniBZvp3UcpO8A"
    private let deleteClaim = "351a635f0149c5242f45161a1bd81cffb4755d860ba6cb342104ec4dd7d43a5d"

    /// An account with a password: the card offers to link Google. Google's page closed says nothing;
    /// failed, and a sign-in the server could not check, each say so and end nothing; a Google account
    /// that opens another account is refused, and the account is asked for again; then linked, with
    /// Unlink, and unlinked.
    @MainActor
    func testAPasswordAccountLinksAndUnlinksGoogle() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer(
            "GET", "/api/me",
            try .fixture("me-password.json", scenario: answers), try .fixture("me-password.json", scenario: answers)
        )
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/google/nonce", try .fixture("link-nonce.json", scenario: answers))
        server.answer(
            "POST", "/api/me/google",
            try .fixture("link-failed.json", scenario: answers),
            try .fixture("link-taken.json", scenario: answers),
            try .fixture("linked-password.json", scenario: answers)
        )
        server.answer("DELETE", "/api/me/google", try .fixture("unlinked-password.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.google: "cancel,fail,sam"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let link = app.buttons["google-link"]
        reach(link, app)
        pause(1)
        snap("settings-signing-in-password")
        XCTAssertTrue(app.staticTexts["Signing in"].exists)
        XCTAssertTrue(app.staticTexts["With your name and password."].exists)
        XCTAssertEqual(link.label, "Link a Google account")
        XCTAssertFalse(app.buttons["Unlink"].exists, "Unlink shows with no Google account linked")
        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200"], "Settings sent more than its AI estimates when it appeared")

        // Closed: nothing said, nothing linked.
        link.tap()
        XCTAssertTrue(waitFor { server.answered.count == 4 }, "no nonce was asked for")
        pause(1)
        XCTAssertFalse(app.staticTexts["Sign in with Google did not finish. Try again."].exists, "closing the page said something")
        XCTAssertTrue(server.requests("POST", "/api/me/google").isEmpty, "a closed page linked")

        // Google's page fails.
        reach(link, app)
        link.tap()
        XCTAssertTrue(app.staticTexts["Sign in with Google did not finish. Try again."].waitForExistence(timeout: 10), "a failed page said nothing")
        XCTAssertTrue(server.requests("POST", "/api/me/google").isEmpty, "a failed page sent a link")

        // The server cannot check it: said, and still signed in.
        reach(link, app)
        link.tap()
        let unchecked = app.staticTexts["That Google sign-in could not be checked. Sign in with Google again."].waitForExistence(timeout: 10)
        snap("settings-google-link-failed")
        XCTAssertTrue(unchecked, "the server's refusal was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a refused link signed out")

        // A Google account that opens another account: said, and the account asked for again.
        reach(link, app)
        link.tap()
        let taken = app.staticTexts["That Google account already opens a different account here, so it was not linked."].waitForExistence(timeout: 10)
        XCTAssertTrue(taken, "the 409 was not said")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "the account was not asked for again")
        snap("settings-google-link-taken")

        // Linked.
        reach(link, app)
        link.tap()
        let linked = app.staticTexts["google-linked"]
        XCTAssertTrue(linked.waitForExistence(timeout: 10), "the card does not show the Google account linked")
        let unlink = app.buttons["Unlink"]
        reach(unlink, app)
        pause(1)
        snap("settings-google-linked")
        XCTAssertEqual(linked.label, "Google account linked: sam@example.com")
        XCTAssertTrue(app.staticTexts["Your Google account is linked. You can sign in with it from now on."].exists)
        XCTAssertFalse(app.buttons["google-link"].exists, "Link still shows with a Google account linked")
        XCTAssertFalse(app.staticTexts["That Google account already opens a different account here, so it was not linked."].exists, "the refusal was still said")

        // Unlinked.
        unlink.tap()
        XCTAssertTrue(app.staticTexts["Your Google account is unlinked."].waitForExistence(timeout: 10), "unlinking said nothing")
        XCTAssertTrue(link.waitForExistence(timeout: 5), "Link does not come back once Google is unlinked")
        reach(link, app)
        snap("settings-google-unlinked")
        XCTAssertFalse(linked.exists)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/google/nonce 200",
            "POST /api/me/google/nonce 200",
            "POST /api/me/google/nonce 200", "POST /api/me/google 401",
            "POST /api/me/google/nonce 200", "POST /api/me/google 409", "GET /api/me 200",
            "POST /api/me/google/nonce 200", "POST /api/me/google 200",
            "DELETE /api/me/google 200",
        ])
        for request in server.requests("POST", "/api/me/google") {
            let sent = body(request)
            XCTAssertEqual(sent["id_token"] as? String, "fake:sam:\(linkClaim)")
            XCTAssertEqual(sent["nonce"] as? String, linkNonce)
            XCTAssertEqual(sent.count, 2, "more than the token and the nonce was sent")
        }
        XCTAssertTrue(server.requests.allSatisfy { $0.header("Authorization") == "Bearer \(token)" }, "a request went without the token")
    }

    /// An account that only Apple opens links Google: the card then says both open it, and that once Google
    /// is unlinked only Apple will.
    @MainActor
    func testAnAppleAccountLinksGoogle() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-apple.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/google/nonce", try .fixture("link-nonce.json", scenario: answers))
        server.answer("POST", "/api/me/google", try .fixture("linked-apple.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.google: "ann"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let link = app.buttons["google-link"]
        reach(link, app)
        pause(1)
        snap("settings-signing-in-apple")
        XCTAssertTrue(app.staticTexts["With Apple only. This account has no password."].exists)
        XCTAssertTrue(app.staticTexts["Apple account linked: ann@privaterelay.example"].exists)

        link.tap()
        let note = app.staticTexts["Once Google is unlinked, this account signs in only with Apple."]
        XCTAssertTrue(note.waitForExistence(timeout: 10), "the card does not say what unlinking leaves")
        reach(note, app)
        pause(1)
        snap("settings-google-linked-apple")
        XCTAssertTrue(app.staticTexts["With Google or Apple. This account has no password."].exists)
        XCTAssertEqual(app.staticTexts["google-linked"].label, "Google account linked: ann@example.com")
        XCTAssertTrue(app.buttons["Unlink"].exists, "Unlink does not show though the server says it can")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/google/nonce 200", "POST /api/me/google 200",
        ])
        XCTAssertEqual(body(server.requests("POST", "/api/me/google").first)["id_token"] as? String, "fake:ann:\(linkClaim)")
    }

    /// An account that only Google opens: no Link and no Unlink. Deleted with a fresh Google sign-in: the
    /// question first; Google's page failing, a sign-in the server could not check and another Google
    /// account each refused, still signed in; then deleted, and on sign-in with no token.
    @MainActor
    func testAGoogleOnlyAccountIsDeletedAfterItsConfirmation() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-google.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/delete/google/nonce", try .fixture("delete-nonce.json", scenario: answers))
        server.answer(
            "POST", "/api/me/delete/google",
            try .fixture("delete-failed.json", scenario: answers),
            try .fixture("delete-wrong-account.json", scenario: answers),
            try .fixture("deleted.json", scenario: answers)
        )
        server.answer("GET", "/api/config", try .fixture("config-google.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.google: "fail,pat"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let linked = app.staticTexts["google-linked"]
        reach(linked, app)
        pause(1)
        snap("settings-signing-in-google")
        XCTAssertEqual(linked.label, "Google account linked: pat@example.com")
        XCTAssertTrue(app.staticTexts["With Google only. This account has no password."].exists)
        XCTAssertFalse(app.buttons["Unlink"].exists, "Unlink shows though Google is the only way in")
        XCTAssertFalse(app.buttons["google-link"].exists)

        let delete = app.buttons["Delete my account…"]
        reach(delete, app)
        snap("settings-delete-google")
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "a Google account is asked for a password")

        // Asked first; Google's page fails.
        delete.tap()
        let alert = app.alerts["Delete your account?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "deleting did not ask first")
        snap("delete-google-question")
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Google then asks you to confirm it is you.")).firstMatch.exists)
        alert.buttons["Delete"].tap()
        XCTAssertTrue(app.staticTexts["Sign in with Google did not finish. Try again."].waitForExistence(timeout: 10), "a failed page said nothing")
        XCTAssertTrue(server.requests("POST", "/api/me/delete/google").isEmpty, "a failed page deleted")

        // The server cannot check it: said, still signed in.
        reach(delete, app)
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        XCTAssertTrue(app.staticTexts["That Google sign-in could not be checked. Sign in with Google again."].waitForExistence(timeout: 10), "the refusal was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a refused deletion signed out")

        // Another Google account: refused, still signed in.
        reach(delete, app)
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        let refused = app.staticTexts["That is not the Google account linked to this one. Nothing was deleted."].waitForExistence(timeout: 10)
        snap("delete-google-refused")
        XCTAssertTrue(refused, "the refusal was not said")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a refused deletion signed out")

        // Deleted.
        reach(delete, app)
        delete.tap()
        app.alerts["Delete your account?"].buttons["Delete"].tap()
        let goodbye = app.staticTexts["Your account was deleted, with everything in it."].waitForExistence(timeout: 10)
        XCTAssertTrue(waitFor { server.requests("GET", "/api/config").count == 1 }, "the sign-in screen did not ask for the config")
        pause(1)
        snap("deleted-goodbye-google")
        XCTAssertTrue(goodbye, "sign-in does not say the account was deleted")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/delete/google/nonce 200",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 401",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 403",
            "POST /api/me/delete/google/nonce 200", "POST /api/me/delete/google 200",
            "GET /api/config 200",
        ])
        for request in server.requests("POST", "/api/me/delete/google") {
            let sent = body(request)
            XCTAssertEqual(sent["id_token"] as? String, "fake:pat:\(deleteClaim)")
            XCTAssertEqual(sent["nonce"] as? String, deleteNonce)
            XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        }
        XCTAssertNil(server.requests("GET", "/api/config").first?.header("Authorization"), "the token was kept after the deletion")
    }

    /// A server with Sign in with Google off for the app: Link is offered, as Settings does not ask whether
    /// Google is on when it appears, and pressed it says Google is not on here.
    @MainActor
    func testLinkingWithGoogleOffForTheAppSaysSo() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-password.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("POST", "/api/me/google/nonce", try .fixture("link-off.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [LaunchSetting.google: "sam"])

        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        let link = app.buttons["google-link"]
        reach(link, app)
        link.tap()
        let said = app.staticTexts["Sign in with Google is not on for this server, so a Google account cannot be linked from the app."].waitForExistence(timeout: 10)
        pause(1)
        snap("settings-google-off")
        XCTAssertTrue(said, "the 404 was not said in the app's words")
        XCTAssertTrue(app.tabBars.buttons["Settings"].exists, "a 404 signed out")
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "POST /api/me/google/nonce 404",
        ])
    }
}
