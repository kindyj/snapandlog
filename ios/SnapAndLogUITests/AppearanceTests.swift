import UIKit
import XCTest

/// Dark by default on a phone set to light, and Settings' "Appearance" (`AppearanceCard`). What is drawn is
/// read from the screen's own pixels: XCUITest gives no colours.
///
/// Only the first test saves a choice, and it ends on Dark; the others give theirs as a launch argument
/// (`Appearance.key`), which is read through UserDefaults for that launch and saved nowhere.
final class AppearanceTests: ScreenshotTestCase {
    private let answers = "settings-answers"
    private let light = ["-appearance", "light"]

    /// The phone set to light: the app is dark all the same. Light, chosen, holds at once, in a sheet, on
    /// Today and after the app is started again; Dark brings the dark back.
    @MainActor
    func testDarkByDefaultThenLightIsKept() throws {
        try XCTSkipUnless(Self.lookArguments.isEmpty, "a run in light gives each launch a look, and this test is about none")
        phoneSetToLight()
        let server = try signedInServer()
        var app = launchApp(server, token: "a-made-up-token")
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        XCTAssertTrue(waitFor { self.pageIs(.dark) }, "Today is not dark on a phone set to light")

        app.tabBars.buttons["Settings"].tap()
        reach(app.buttons["appearance-light"], app)
        snap("settings-appearance-dark", after: 1)
        XCTAssertTrue(app.staticTexts["Appearance"].exists)
        XCTAssertTrue(app.staticTexts["Your choice is kept on this device only."].exists)
        XCTAssertEqual(app.buttons["appearance-dark"].label, "Dark")
        XCTAssertEqual(app.buttons["appearance-light"].label, "Light")
        XCTAssertTrue(app.buttons["appearance-dark"].isSelected, "Dark is not the choice to begin with")
        XCTAssertFalse(app.buttons["appearance-light"].isSelected)

        app.buttons["appearance-light"].tap()
        XCTAssertTrue(waitFor { self.pageIs(.light) }, "Settings did not turn light")
        snap("settings-appearance-light", after: 1)
        XCTAssertTrue(app.buttons["appearance-light"].isSelected)
        XCTAssertFalse(app.buttons["appearance-dark"].isSelected)

        // A sheet follows it.
        let licences = app.buttons["licences-button"]
        reach(licences, app)
        licences.tap()
        XCTAssertTrue(app.staticTexts["licence-text"].waitForExistence(timeout: 10), "the acknowledgements did not open")
        XCTAssertTrue(waitFor { self.pageIs(.light) }, "a sheet is not light")
        app.buttons["Close"].tap()

        // Started again, light from the first screen.
        app = launchApp(server, token: "a-made-up-token")
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load again")
        let kept = waitFor { self.pageIs(.light) }
        snap("today-light")
        XCTAssertTrue(kept, "the choice was not kept")

        app.tabBars.buttons["Settings"].tap()
        reach(app.buttons["appearance-dark"], app)
        XCTAssertTrue(app.buttons["appearance-light"].isSelected)
        app.buttons["appearance-dark"].tap()
        XCTAssertTrue(waitFor { self.pageIs(.dark) }, "Settings did not turn dark again")
        XCTAssertTrue(app.buttons["appearance-dark"].isSelected)

        // Kept on the phone: nothing but the screens' own questions was sent.
        XCTAssertTrue(sent(server).allSatisfy { $0.hasPrefix("GET ") }, "the choice was sent to the server")
    }

    /// Light at the largest text size: the two choices are whole and on the screen, side by side.
    @MainActor
    func testLightAtTheLargestTextSize() throws {
        let server = try signedInServer()
        let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        let app = launchApp(server, token: "a-made-up-token", arguments: light + largest)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        app.tabBars.buttons["Settings"].tap()
        let choices = [app.buttons["appearance-dark"], app.buttons["appearance-light"]]
        let note = app.staticTexts["Your choice is kept on this device only."]
        reach(note, app)
        reach(choices[1], app)
        snap("settings-appearance-light-largest", after: 1)
        XCTAssertTrue(pageIs(.light), "Settings is not light")

        let size = UIContentSizeCategory.accessibilityExtraExtraExtraLarge
        for choice in choices {
            // 6 points on each side of the word (`AppearanceCard`); the one chosen is bold.
            checkWordsAreWhole(choice, at: size, padding: 12, app)
            let line = wordsHeight(choice.label, at: size, width: choice.frame.width).line
            XCTAssertLessThan(choice.frame.height, line * 1.5, "\(choice.label) is broken over two lines")
        }
        checkWordsAreWhole(note, style: .callout, at: size, app)
        XCTAssertLessThanOrEqual(choices[0].frame.maxX, choices[1].frame.minX)
    }

    /// Signed out, in light: Apple's button is its black one, which shows on a light page.
    @MainActor
    func testTheSignInScreenInLight() throws {
        let server = try startServer("apple-answers")
        server.answer("GET", "/api/config", try .fixture("config-apple.json", scenario: "apple-answers"))
        let app = launchApp(server, arguments: light)
        let apple = app.buttons["apple-sign-in"]
        XCTAssertTrue(apple.waitForExistence(timeout: 30), "the Apple button is not on the sign-in screen")
        let lightPage = waitFor { self.pageIs(.light) }
        snap("sign-in-light")
        XCTAssertTrue(lightPage, "the sign-in screen is not light")
        let screen = app.windows.firstMatch.frame
        let edge = CGPoint(x: (apple.frame.minX + 20) / screen.width, y: apple.frame.midY / screen.height)
        XCTAssertLessThan(brightness(at: edge), 0.2, "Apple's button is not black on the light page")
    }

    /// A disabled button is faded once, as the page's is, in both looks: "Next day" on today, 3.3 to 1 in light
    /// and 4.5 in dark. Faded twice it was under 2.
    @MainActor
    func testADisabledButtonCanBeRead() throws {
        let server = try signedInServer()
        for look in [["-appearance", "dark"], light] {
            let app = launchApp(server, token: "a-made-up-token", arguments: look)
            XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
            let next = app.buttons["Next day"]
            XCTAssertTrue(next.exists)
            XCTAssertFalse(next.isEnabled, "there is a day after today")
            // Inside the button's edge: its arrow on the card's colour.
            let ratio = contrast(in: next.frame.insetBy(dx: 6, dy: 6), app)
            XCTAssertGreaterThan(ratio, 3, "a disabled button in \(look[1]) is \(ratio) to 1")
        }
    }

    /// A red action that is off can be read too, in both looks: the other weigh-ins' "Delete" while one is being
    /// deleted, 4.2 to 1 in light and 5.2 in dark. Faded to half it was 2.2 and 2.7.
    @MainActor
    func testADisabledRedButtonCanBeRead() throws {
        for look in [["-appearance", "dark"], light] {
            let server = try startServer("weight-answers", "today-signed-in")
            server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
            server.answer(
                "GET", "/api/weights",
                try .fixture("weights-after-save.json", scenario: "weight-answers"),
                try .fixture("weights-after-delete.json", scenario: "weight-answers")
            )
            let deleting = StubHold()
            server.answer(
                "DELETE", "/api/weights/2026-12-08",
                try .fixture("weigh-in-deleted.json", scenario: "weight-answers").held(by: deleting)
            )
            let app = launchApp(server, token: "a-made-up-token", arguments: look)
            XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
            app.tabBars.buttons["Weight"].tap()
            // For the eye: the chart's three lines in both looks.
            reach(app.descendants(matching: .any)["weight-chart"], app)
            snap("weight-chart-\(look[1])", after: 1)
            let log = app.buttons["weigh-in-log"]
            reach(log, app)
            log.tap()
            let delete = app.buttons["Delete weight for 2026-12-08"]
            reach(delete, app)
            delete.tap()
            // The question's Delete is the only button labelled just "Delete".
            let confirm = app.buttons["Delete"]
            XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Delete did not ask first")
            confirm.tap()
            let other = app.buttons["Delete weight for 2026-12-07"]
            XCTAssertTrue(waitFor { !other.isEnabled }, "the other weigh-ins' Delete is not off while one is deleted")
            reach(other, app)
            snap("weight-delete-off-\(look[1])", after: 1)
            let ratio = contrast(in: other.frame.insetBy(dx: 6, dy: 6), app)
            XCTAssertGreaterThan(ratio, 4, "a disabled red button in \(look[1]) is \(ratio) to 1")
            deleting.release()
            XCTAssertTrue(delete.waitForNonExistence(timeout: 10), "the deleted weigh-in is still in the log")
        }
    }

    /// A photo scrolled under the title bar leaves the title readable, in both looks: iOS chooses the bar's ink by
    /// what is under it, and in light it wrote the title in white on the page's near-white.
    @MainActor
    func testTheTitleIsReadOverAScrolledPhoto() throws {
        let server = try signedInServer()
        for look in [["-appearance", "dark"], light] {
            let app = launchApp(server, token: "a-made-up-token", environment: ["SNAPLOG_TEST_PHOTO": "1"], arguments: look)
            XCTAssertTrue(app.buttons["Dinner: log a food"].waitForExistence(timeout: 30), "Today did not load")
            app.buttons["Dinner: log a food"].tap()
            XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10))
            app.buttons["photo-pick"].tap()
            XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
            app.buttons["Choose a photo"].tap()
            XCTAssertTrue(app.images["log-photo"].waitForExistence(timeout: 10), "the photo was not shown")
            app.swipeUp()
            snap("log-title-over-photo-\(look[1])", after: 1)
            let title = app.navigationBars["Log a food"].staticTexts["Log a food"]
            XCTAssertLessThan(app.images["log-photo"].frame.minY, title.frame.minY, "the photo is not under the title")
            let ratio = contrast(in: title.frame, app)
            XCTAssertGreaterThan(ratio, 7, "the title in \(look[1]) is \(ratio) to 1")
        }
    }

    // MARK: Helpers

    private enum Look { case dark, light }

    @MainActor
    private func signedInServer() throws -> StubServer {
        let server = try startServer(answers)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        return server
    }

    /// The phone's own setting, put back when the test ends.
    @MainActor
    private func phoneSetToLight() {
        let before = XCUIDevice.shared.appearance
        XCUIDevice.shared.appearance = .light
        addTeardownBlock { @MainActor in XCUIDevice.shared.appearance = before }
    }

    /// Whether the page, seen in its left margin halfway down, is `Theme.background` in this look.
    @MainActor
    private func pageIs(_ look: Look) -> Bool {
        let page = brightness(at: CGPoint(x: 0.01, y: 0.5))
        return look == .dark ? page < 0.12 : page > 0.92
    }

    /// The contrast, as WCAG 2 has it, between the brightest and the darkest pixel in a part of the screen, given
    /// in points.
    @MainActor
    private func contrast(in part: CGRect, _ app: XCUIApplication) -> CGFloat {
        let screen = app.windows.firstMatch.frame
        guard let image = XCUIScreen.main.screenshot().image.cgImage else {
            XCTFail("the screen could not be read")
            return 0
        }
        let scale = CGFloat(image.width) / screen.width
        let pixels = CGRect(x: part.minX * scale, y: part.minY * scale, width: part.width * scale, height: part.height * scale).integral
        let width = Int(pixels.width), height = Int(pixels.height)
        guard let crop = image.cropping(to: pixels), let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              )
        else {
            XCTFail("that part of the screen could not be read")
            return 0
        }
        context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let data = context.data else { return 0 }
        let bytes = data.bindMemory(to: UInt8.self, capacity: width * height * 4)
        func linear(_ byte: UInt8) -> CGFloat {
            let v = CGFloat(byte) / 255
            return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        var darkest: CGFloat = 1
        var brightest: CGFloat = 0
        for pixel in 0..<(width * height) {
            let at = pixel * 4
            let light = 0.2126 * linear(bytes[at]) + 0.7152 * linear(bytes[at + 1]) + 0.0722 * linear(bytes[at + 2])
            darkest = min(darkest, light)
            brightest = max(brightest, light)
        }
        return (brightest + 0.05) / (darkest + 0.05)
    }

    /// The brightness, 0 to 1, of the screen at a point given as fractions of its width and height.
    @MainActor
    private func brightness(at point: CGPoint) -> CGFloat {
        guard let screen = XCUIScreen.main.screenshot().image.cgImage,
              let dot = screen.cropping(to: CGRect(
                x: (point.x * CGFloat(screen.width)).rounded(), y: (point.y * CGFloat(screen.height)).rounded(), width: 1, height: 1
              )),
              let grey = CGContext(
                data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 1,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
              )
        else {
            XCTFail("the screen could not be read")
            return 0.5
        }
        grey.draw(dot, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        guard let byte = grey.data?.load(as: UInt8.self) else { return 0.5 }
        return CGFloat(byte) / 255
    }
}
