import XCTest

final class LaunchTests: ScreenshotTestCase {
    /// Launches the app signed out and checks the sign-in screen and the app's name are on it.
    @MainActor
    func testLaunchShowsAppName() throws {
        let app = XCUIApplication()
        // No token (SNAPLOG_TOKEN set but empty keeps the Keychain out of it), so the sign-in screen
        // shows. The address is one nothing listens on, so its request for /api/config fails at once,
        // and shows no Apple button, instead of reaching the live site. Both are read by a Debug build
        // only.
        app.launchEnvironment["SNAPLOG_TOKEN"] = ""
        app.launchEnvironment["SNAPLOG_BASE_URL"] = "http://127.0.0.1:9"
        app.launchArguments = Self.lookArguments
        app.launch()

        let signIn = app.buttons["Sign in"].waitForExistence(timeout: 30)
        let shown = app.staticTexts["Snap and Log"].exists

        snap("launch-screen")

        XCTAssertTrue(signIn, "the sign-in screen is not on screen")
        XCTAssertTrue(shown, "the app's name is not on screen")

        // Pressed with both fields empty, Sign in sends nothing and puts the cursor in Name, as a browser
        // does with `required`.
        app.buttons["Sign in"].tap()
        if Self.picturesAsked { _ = app.keyboards.firstMatch.waitForExistence(timeout: 5) }
        snap("sign-in-keyboard")

        // The labels VoiceOver reads, the visible ones above the fields being hidden from it.
        XCTAssertTrue(app.textFields["Name"].exists, "the name field has no label")
        XCTAssertTrue(app.secureTextFields["Password"].exists, "the password field has no label")
    }

    /// Portrait only (ios/project.yml): with the phone on its side, the app stays upright.
    @MainActor
    func testTheAppStaysUprightWhenThePhoneIsTurned() throws {
        let app = XCUIApplication()
        app.launchEnvironment["SNAPLOG_TOKEN"] = ""
        app.launchEnvironment["SNAPLOG_BASE_URL"] = "http://127.0.0.1:9"
        app.launchArguments = Self.lookArguments
        app.launch()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 30), "the sign-in screen is not on screen")

        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        // Time for a turn to happen: nothing on screen says that none will.
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        let window = app.windows.firstMatch.frame
        XCTAssertLessThan(window.width, window.height, "the app turned with the phone")
    }

    /// A sign-in kept from before that cannot be checked at launch (no server answers) is not signed
    /// out: the app says so and offers Try again. Sign out then works with no network.
    @MainActor
    func testAFailedCheckAtLaunchKeepsTheSignIn() throws {
        let app = XCUIApplication()
        app.launchEnvironment["SNAPLOG_TOKEN"] = "a-made-up-token-no-server-will-see"
        app.launchEnvironment["SNAPLOG_BASE_URL"] = "http://127.0.0.1:9"
        app.launchArguments = Self.lookArguments
        app.launch()

        let retry = app.buttons["Try again"].waitForExistence(timeout: 30)
        snap("check-failed")
        XCTAssertTrue(retry, "a failed check at launch did not offer Try again")
        XCTAssertTrue(app.staticTexts["No connection to the server."].exists, "the failure is not said")

        app.buttons["Sign out"].tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 10), "signing out with no network did not show sign-in")
    }
}
