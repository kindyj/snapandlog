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
        phoneSetToLight()
        let server = try signedInServer()
        var app = launchApp(server, token: "a-made-up-token")
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        XCTAssertTrue(waitFor { self.pageIs(.dark) }, "Today is not dark on a phone set to light")

        app.tabBars.buttons["Settings"].tap()
        reach(app.buttons["appearance-light"], app)
        snap("settings-appearance-dark")
        XCTAssertTrue(app.staticTexts["Appearance"].exists)
        XCTAssertTrue(app.staticTexts["Your choice is kept on this device only."].exists)
        XCTAssertEqual(app.buttons["appearance-dark"].label, "Dark")
        XCTAssertEqual(app.buttons["appearance-light"].label, "Light")
        XCTAssertTrue(app.buttons["appearance-dark"].isSelected, "Dark is not the choice to begin with")
        XCTAssertFalse(app.buttons["appearance-light"].isSelected)

        app.buttons["appearance-light"].tap()
        XCTAssertTrue(waitFor { self.pageIs(.light) }, "Settings did not turn light")
        pause(1) // the tab bar fades to its light look
        snap("settings-appearance-light")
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
        snap("settings-appearance-light-largest")
        XCTAssertTrue(pageIs(.light), "Settings is not light")

        let size = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: size)
        let bold = UIFont.systemFont(ofSize: font.pointSize, weight: .semibold)
        let screen = app.windows.firstMatch.frame
        for choice in choices {
            let words = (choice.label as NSString).size(withAttributes: [.font: bold])
            XCTAssertGreaterThanOrEqual(choice.frame.width, words.width, "\(choice.label) does not fit its button")
            XCTAssertGreaterThan(choice.frame.height, font.lineHeight * 0.9, "\(choice.label) is not at the largest size")
            XCTAssertLessThan(choice.frame.height, font.lineHeight * 1.5, "\(choice.label) is broken over two lines")
            XCTAssertTrue(screen.minX <= choice.frame.minX && choice.frame.maxX <= screen.maxX, "\(choice.label) runs off the screen")
        }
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
