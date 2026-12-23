import XCTest

/// The launch-environment settings a Debug build of the app reads, named here once for every UI test.
/// Each must match the name the app reads.
enum LaunchSetting {
    /// The server's address: `APIClient.baseURLSetting` in ios/SnapAndLog/Networking/APIClient+Live.swift.
    static let baseURL = "SNAPLOG_BASE_URL"
    /// A session token, so the app starts signed in: `APIClient.tokenSetting`.
    static let token = "SNAPLOG_TOKEN"
    /// What each showing of Apple's sheet comes to: `AppleStandIn.setting` in
    /// ios/SnapAndLog/Features/Auth/AppleStandIn.swift. "cancel", "fail", or a made-up Apple account's
    /// name, in turn, separated by commas; the last repeats.
    static let apple = "SNAPLOG_TEST_APPLE"
    /// The given name the stand-in hands over with its first sign-in: `AppleStandIn.nameSetting`.
    static let appleName = "SNAPLOG_TEST_APPLE_NAME"
    /// What each trip to Google's page comes to: `GoogleStandIn.setting` in
    /// ios/SnapAndLog/Features/Auth/GoogleStandIn.swift. "cancel", "fail", or a made-up Google account's
    /// name, in turn, separated by commas; the last repeats.
    static let google = "SNAPLOG_TEST_GOOGLE"
    /// The codes the camera's stand-in shows, frame by frame: `ScanStandIn.setting` in
    /// ios/SnapAndLog/Features/Barcode/ScanStandIn.swift.
    static let scan = "SNAPLOG_TEST_SCAN"
    /// Set for every launch: "Create a new account"'s password asks iOS for no strong password
    /// (`NewPassword.testSetting` in ios/SnapAndLog/Features/Auth/NewPassword.swift). iOS's "Use Strong
    /// Password?" sheet comes when it chooses, even after the first key, and takes the keys typed meanwhile.
    static let noStrongPassword = "SNAPLOG_TEST_NO_STRONG_PASSWORD"
}

/// The base class for a UI test that feeds the app canned answers and keeps named screenshots
/// (docs/ios.md, "Writing a UI test with canned answers"):
///
///     final class TodayTests: ScreenshotTestCase {
///         @MainActor
///         func testEmptyDay() throws {
///             let server = try startServer("today-answers", "today-signed-in")
///             server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
///             let app = launchApp(server, token: "a-made-up-token")
///             let shown = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30)
///             snap("today-empty")
///             XCTAssertTrue(shown)
///         }
///     }
///
/// It keeps no XCUIApplication of its own: a test holds the one `launchApp` gives it.
class ScreenshotTestCase: XCTestCase {
    /// Starts a stand-in server answering from these scenario folders of Fixtures/, searched in order.
    /// When the test ends the server stops, and the test fails once for each request it could not answer.
    @MainActor
    func startServer(_ scenarios: String...) throws -> StubServer {
        let server = try StubServer(scenarios: scenarios)
        try server.start()
        addTeardownBlock {
            server.stop()
            for failure in server.failures {
                XCTFail("Stand-in server: \(failure)")
            }
        }
        return server
    }

    /// Launches the app pointed at `server`, signed in with `token` when one is given, with any other
    /// launch-environment settings in `environment`. Set answers in code on the server before this: the
    /// app may ask for them as it starts.
    @MainActor
    func launchApp(
        _ server: StubServer, token: String? = nil, environment: [String: String] = [:], arguments: [String] = []
    ) -> XCUIApplication {
        let app = XCUIApplication()
        var settings = environment
        settings[LaunchSetting.baseURL] = server.baseURL
        // Always set, "" for signed out: with it set the app keeps its token in memory for this launch
        // and never touches the simulator's Keychain, so one test's sign-in cannot reach the next.
        settings[LaunchSetting.token] = token ?? ""
        settings[LaunchSetting.noStrongPassword] = "1"
        app.launchEnvironment = settings
        app.launchArguments = arguments
        app.launch()
        return app
    }

    /// Keeps a picture of the whole screen as a PNG named `name`, which the iOS workflow puts in the
    /// ios-screenshot artifact as `<name>.png`. A name is letters, digits, ".", "-" and "_", and is unique
    /// across the run: name it after the screen and the state, such as "today-empty". Take it before the
    /// test's checks, so a failed run keeps a picture of what was there instead.
    @MainActor
    func snap(_ name: String) {
        guard name.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]*$"#, options: .regularExpression) != nil else {
            XCTFail("A screenshot's name is letters, digits, \".\", \"-\" and \"_\": \(name)")
            return
        }
        let attachment = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Every request the stand-in received, once each has had its answer sent, as "METHOD target status".
    /// A request received and not answered makes the list shorter than the one expected.
    @MainActor
    func sent(_ server: StubServer) -> [String] {
        let answered = server.waitForAnswers()
        XCTAssertEqual(answered.count, server.requests.count, "a request was not answered")
        XCTAssertEqual(server.failures, [])
        return answered.map(\.description)
    }

    /// Waits up to `timeout` seconds for `condition`, which may look at the app (on the main actor).
    @MainActor
    func waitFor(timeout: TimeInterval = 10, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() >= deadline { return false }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return true
    }

    /// Waits up to `timeout` seconds for `field` to hold the keyboard's focus. `app.typeText` types into
    /// whatever holds it, so a test that types where the app has put the cursor waits for this first, never
    /// for a fixed time (docs/ios.md, "Traps").
    @MainActor
    func waitForFocus(_ field: XCUIElement, timeout: TimeInterval = 10) -> Bool {
        waitFor(timeout: timeout) { field.exists && field.hasKeyboardFocus }
    }

    /// Types `keys` into `field`, which has the keyboard's focus, and returns once the field holds `text`
    /// (by default `keys` without a closing Return). Use it for all typing that a tap or another field's
    /// typing follows: the keys can reach the app after `typeText` has returned (docs/ios.md, "Traps"). A
    /// secure field gives bullets for its value, so for one it is their number that is compared. A field may
    /// drop the spaces at either end, and an emptied one may give its placeholder.
    @MainActor
    func typeAndWait(
        _ keys: String, into field: XCUIElement, holding text: String? = nil,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        field.typeText(keys)
        let wanted = text ?? keys.trimmingCharacters(in: .newlines)
        let trimmed = wanted.trimmingCharacters(in: .whitespaces)
        let secure = field.elementType == .secureTextField
        let held = waitFor(timeout: 30) {
            guard field.exists else { return false }
            let value = field.value as? String ?? ""
            if wanted.isEmpty { return value.isEmpty || value == field.placeholderValue }
            if secure { return value != field.placeholderValue && value.count == wanted.count }
            return value == wanted || (!trimmed.isEmpty && value == trimmed)
        }
        XCTAssertTrue(held, "\(field) holds \(String(describing: field.value)), not \(wanted)", file: file, line: line)
    }

    /// Deletes `count` characters before the cursor of `field`, types `text` in their place, and returns
    /// once the field holds `text`.
    @MainActor
    func replaceText(
        in field: XCUIElement, deleting count: Int, with text: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let keys = String(repeating: XCUIKeyboardKey.delete.rawValue, count: count) + text
        typeAndWait(keys, into: field, holding: text, file: file, line: line)
    }

    @MainActor
    func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }

    /// Scrolls the page up or down until `element` can be tapped, clear of the tab bar when there is one:
    /// a tap on a part of the page under the bar lands on the bar, though `isHittable` says yes.
    @MainActor
    func reach(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        // Looked at before waiting: waitForExistence first looks about a second after it is called, even at
        // an element that is there. The loop below still checks that it can be tapped.
        XCTAssertTrue(element.exists || element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        let screen = app.windows.firstMatch.frame
        let tabBar = app.tabBars.firstMatch
        let floor = tabBar.exists ? tabBar.frame.minY : screen.maxY
        func clear() -> Bool {
            element.isHittable && element.frame.midY < floor
        }
        for _ in 0..<10 {
            if clear() { break }
            if element.frame.midY < screen.midY {
                app.swipeDown()
            } else {
                app.swipeUp()
            }
        }
        XCTAssertTrue(clear(), "\(element) could not be scrolled to", file: file, line: line)
    }

    /// To the home screen and back, as to the browser.
    @MainActor
    func awayAndBack(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    }

    /// A request's JSON body, as an object.
    func body(_ request: RecordedRequest?) -> [String: Any] {
        guard let request, let object = try? JSONSerialization.jsonObject(with: request.body) as? [String: Any] else {
            return [:]
        }
        return object
    }

    /// The swipe back from the screen's leading edge, a quick flick across it.
    @MainActor
    func swipeBackFromTheEdge(_ app: XCUIApplication) {
        flick(app, from: CGVector(dx: 0.01, dy: 0.5), to: CGVector(dx: 0.9, dy: 0.5))
    }

    /// iOS 26's swipe back from inside the page, away from the edge. It starts `y` of the way down, where
    /// the screen has nothing that takes a touch, such as the editor's photo (0.22).
    @MainActor
    func swipeBackInThePage(_ app: XCUIApplication, y: CGFloat = 0.22) {
        flick(app, from: CGVector(dx: 0.15, dy: y), to: CGVector(dx: 0.95, dy: y))
    }

    @MainActor
    private func flick(_ app: XCUIApplication, from: CGVector, to: CGVector) {
        app.coordinate(withNormalizedOffset: from)
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: to), withVelocity: .fast, thenHoldForDuration: 0)
    }
}

extension XCUIElement {
    /// Whether the element holds the keyboard's focus, what `typeText`'s "Neither element nor any descendant
    /// has keyboard focus" checks. XCTest gives it only by key-value coding. The public `hasFocus` is what
    /// Apple calls UI focus, a different thing, which these tests have not been tried with.
    var hasKeyboardFocus: Bool {
        (value(forKey: "hasKeyboardFocus") as? Bool) ?? false
    }
}
