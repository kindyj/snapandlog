import UIKit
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

/// The base class for a UI test that feeds the app canned answers and can keep named screenshots
/// (docs/ios.md, "Writing a UI test with canned answers"):
///
///     final class TodayTests: ScreenshotTestCase {
///         @MainActor
///         func testEmptyDay() throws {
///             let server = try startServer("today-answers", "today-signed-in")
///             server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
///             let app = launchApp(server, token: "a-made-up-token")
///             let shown = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30)
///             snap("today-empty", after: 1)
///             XCTAssertTrue(shown)
///         }
///     }
///
/// It keeps no XCUIApplication of its own: a test holds the one `launchApp` gives it.
class ScreenshotTestCase: XCTestCase {
    /// Whether this run asked for screenshots: the iOS workflow sets it from "ios-screenshots: yes" in a
    /// pull request's description, or its "screenshots" input (docs/ios.md, "Asking for screenshots").
    static let picturesAsked = ProcessInfo.processInfo.environment["SNAPLOG_TEST_SCREENSHOTS"] == "1"

    /// The launch arguments of the look this run asked for: none for the app's own choice, dark, or Light as if
    /// chosen in Settings, saved nowhere. The workflow sets it from "ios-look: light" in a pull request's
    /// description, or its "look" input (docs/ios.md, "The whole suite in light").
    static let lookArguments = ProcessInfo.processInfo.environment["SNAPLOG_TEST_LOOK"] == "light" ? ["-appearance", "light"] : []

    /// Whether this test has kept the picture of its first failure.
    private var failurePictured = false

    /// At a test's first failure, keeps a picture of what was on screen, whether or not the run asked for
    /// screenshots: "failure-<class>-<test>".
    override func record(_ issue: XCTIssue) {
        // An issue may be only a warning (`isFailure` false), which leaves the test passing: XCTest gives
        // some of its own. Set first: taking the picture can itself fail, which comes back here.
        if issue.isFailure, !failurePictured, Thread.isMainThread {
            failurePictured = true
            // `name` is "-[Class test]", or "-[Module.Class test]".
            let test = name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.suffix(2)
            let png = MainActor.assumeIsolated { XCUIScreen.main.screenshot().pngRepresentation }
            keep(png, as: "failure-" + test.joined(separator: "-"))
        }
        super.record(issue)
    }

    private func keep(_ png: Data, as name: String) {
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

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
        // The test's own come last, so a look it gives itself is the one read.
        app.launchArguments = Self.lookArguments + arguments
        app.launch()
        return app
    }

    /// In a run that asked for screenshots, waits `seconds` for the screen to stop moving, then keeps a
    /// picture of it as a PNG named `name`, which the iOS workflow puts in the ios-screenshot artifact as
    /// `<name>.png`. In any other run it does nothing, and does not wait: so no check may lean on it, for
    /// what it shows or for the time it takes. A name is letters, digits, ".", "-" and "_", and is unique
    /// across the run: name it after the screen and the state, such as "today-empty".
    @MainActor
    func snap(_ name: String, after seconds: TimeInterval = 0) {
        guard name.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]*$"#, options: .regularExpression) != nil else {
            XCTFail("A screenshot's name is letters, digits, \".\", \"-\" and \"_\": \(name)")
            return
        }
        guard Self.picturesAsked else { return }
        if seconds > 0 { pause(seconds) }
        keep(XCUIScreen.main.screenshot().pngRepresentation, as: name)
    }

    /// The height `words` take in `width` points of a text style at a text size, and that of one line.
    /// Bold words are wider, so they may need a line more.
    @MainActor
    func wordsHeight(
        _ words: String, style: UIFont.TextStyle = .body, bold: Bool = false, at size: UIContentSizeCategory, width: CGFloat
    ) -> (height: CGFloat, line: CGFloat) {
        var font = UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: size))
        if bold, let heavier = font.fontDescriptor.withSymbolicTraits(.traitBold) {
            font = UIFont(descriptor: heavier, size: 0) // 0 keeps the descriptor's size
        }
        let box = (words as NSString).boundingRect(
            // A point over: a text's frame is as wide as its longest line, to a fraction of a point.
            with: CGSize(width: width + 1, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font], context: nil
        )
        let lines = max(1, (box.height / font.lineHeight).rounded())
        return (lines * font.lineHeight, font.lineHeight)
    }

    /// `element` is drawn with all its words at the text size `size`: it lies within the screen's width and
    /// is tall enough for every line its words need in its own width, less `padding`, what the control puts
    /// beside them. Heights are what says so: XCUITest gives a text's whole label even when it is drawn cut
    /// short. It fails too if the app is not at `size`, or the words are in a font of a fixed size. `words`
    /// is given where the label is not what is drawn. Half a line is allowed for rounding.
    @MainActor
    func checkWordsAreWhole(
        _ element: XCUIElement, _ words: String? = nil, style: UIFont.TextStyle = .body, at size: UIContentSizeCategory,
        padding: CGFloat = 0, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue(element.exists || element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        let frame = element.frame
        let screen = app.windows.firstMatch.frame
        XCTAssertGreaterThanOrEqual(frame.minX, screen.minX, "\(element) runs off the left: \(frame)", file: file, line: line)
        XCTAssertLessThanOrEqual(frame.maxX, screen.maxX, "\(element) runs off the right: \(frame)", file: file, line: line)
        let need = wordsHeight(words ?? element.label, style: style, at: size, width: frame.width - padding)
        XCTAssertGreaterThan(
            frame.height, need.height - need.line / 2,
            "\(element) is cut short: \(frame), its words need \(need.height) points", file: file, line: line
        )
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

    /// `words` comes onto the screen where it can be seen: it can be tapped where it is, and it is above
    /// the Done over the keyboard when that shows.
    @MainActor
    func assertSaidInSight(_ words: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(words.waitForExistence(timeout: 10), "\(words) was not said", file: file, line: line)
        let done = app.toolbars.buttons["Done"]
        XCTAssertTrue(
            waitFor { words.isHittable && (!done.exists || words.frame.maxY <= done.frame.minY) },
            "\(words) is out of sight", file: file, line: line
        )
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

    /// Scrolls the page up or down until `element` can be tapped, clear of the tab bar when there is one, of
    /// the keyboard while it is up, and of the strip of the page's colour under the clock (`Page`): a tap on a
    /// part of the page under one of them lands on it, though `isHittable` can say yes. Under the keyboard it
    /// says yes where there is no key, as between the emoji and dictation buttons at its foot.
    ///
    /// While the keyboard is up the page is dragged by the distance the element has to go. A swipe scrolls
    /// further than the page shows above the keyboard, so swipes can carry the element past it each way.
    @MainActor
    func reach(_ element: XCUIElement, _ app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        // Looked at before waiting: waitForExistence first looks about a second after it is called, even at
        // an element that is there. The loop below still checks that it can be tapped.
        XCTAssertTrue(element.exists || element.waitForExistence(timeout: 10), "\(element) is not there", file: file, line: line)
        let screen = app.windows.firstMatch.frame
        let tabBar = app.tabBars.firstMatch
        let floor = tabBar.exists ? tabBar.frame.minY : screen.maxY
        let ceiling: CGFloat = 62 // the height of the clock's strip on the iPhone 17 the tests run on
        func clear() -> Bool {
            guard element.isHittable else { return false }
            let middle = element.frame.midY
            guard middle < floor, middle > ceiling else { return false }
            guard let top = keyboardTop(app) else { return true }
            return middle < top
        }
        for _ in 0..<10 {
            if clear() { break }
            let middle = element.frame.midY
            if let top = keyboardTop(app), middle <= ceiling || middle >= top {
                dragPage(up: middle - (ceiling + top) / 2, above: top, on: screen, app)
            } else if middle < screen.midY {
                app.swipeDown()
            } else {
                app.swipeUp()
            }
        }
        XCTAssertTrue(clear(), "\(element) could not be scrolled to", file: file, line: line)
    }

    /// The keyboard's top edge, or nil when it is not up. From a snapshot, as the keyboard may be on its
    /// way out: `frame` fails the test once it has gone.
    @MainActor
    private func keyboardTop(_ app: XCUIApplication) -> CGFloat? {
        let keyboard = app.keyboards.firstMatch
        guard keyboard.exists else { return nil }
        return (try? keyboard.snapshot())?.frame.minY
    }

    /// Moves the page `distance` points up, or down when it is negative, as far as one drag above the
    /// keyboard goes. The finger stays 100 points clear of the keyboard's edge: iOS's suggestions and the
    /// app's own "Done" bar stand above that edge and are not in the keyboard's frame, and a drag that starts
    /// on one scrolls nothing. In the page's left margin, where no field or button takes the touch, and held
    /// at the end, so the page stops with the finger.
    @MainActor
    private func dragPage(up distance: CGFloat, above keyboardTop: CGFloat, on screen: CGRect, _ app: XCUIApplication) {
        let high = screen.height * 0.2
        let low = keyboardTop - 100
        let by = min(low - high, max(high - low, distance))
        let start = by > 0 ? low : high
        let corner = app.coordinate(withNormalizedOffset: .zero)
        corner.withOffset(CGVector(dx: screen.width * 0.02, dy: start)).press(
            forDuration: 0.1, thenDragTo: corner.withOffset(CGVector(dx: screen.width * 0.02, dy: start - by)),
            withVelocity: .slow, thenHoldForDuration: 0.3
        )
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
