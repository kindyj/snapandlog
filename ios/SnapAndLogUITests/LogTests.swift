import XCTest

/// "Log a food" (LogFoodView) and the editor it opens, on the real server's answers kept in
/// Fixtures/log-answers (docs/ios.md, "Log a food"). Each test sets the account (/api/me) and the day in
/// code, as Today asks for the phone's own date (`TodayTests.day`). The meals are saved on that day.
final class LogTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "log-answers"
    private let photoSetting = "SNAPLOG_TEST_PHOTO"
    private let parts = ["breakfast": "Breakfast", "lunch": "Lunch", "dinner": "Dinner", "snack": "Snacks"]

    /// The phone this was first tried on is set to larger text, by its screenshots one of the
    /// accessibility sizes. The target and the two buttons under a photo keep their words whole, which is
    /// read from their heights: XCUITest reports a button's whole label even when it is drawn cut short.
    /// Remove must take the photo away.
    @MainActor
    func testThePhotoAreaInLargerText() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        let app = launchApp(
            server, token: token, environment: [photoSetting: "1"],
            arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        )

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10))
        snap("log-empty-larger-text", after: 1)
        // The target's two lines, in a box that adds 32 points across; down it, those, the camera's 40 and
        // two gaps of 8.
        let target = app.buttons["photo-pick"].frame
        let title = wordsHeight("Take or choose a photo", bold: true, at: .accessibilityLarge, width: target.width - 32)
        let under = wordsHeight("The whole plate, from above if you can", style: .subheadline, at: .accessibilityLarge, width: target.width - 32)
        XCTAssertGreaterThan(target.height, title.height + under.height + 88 - under.line / 2, "the target's words are cut short: \(target)")

        app.buttons["photo-pick"].tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5))
        app.buttons["Choose a photo"].tap()
        XCTAssertTrue(app.images["log-photo"].waitForExistence(timeout: 10), "the photo was not shown")
        snap("log-photo-larger-text", after: 1)
        let change = app.buttons["photo-pick"]
        let remove = app.buttons["Remove the photo"]
        XCTAssertTrue(waitFor { change.isHittable && remove.isHittable }, "the buttons under the photo cannot be tapped")
        // `PhotoRowButton`'s 14 points at each side of its words.
        checkWordsAreWhole(change, "Change photo", at: .accessibilityLarge, padding: 28, app)
        checkWordsAreWhole(remove, "Remove", at: .accessibilityLarge, padding: 28, app)

        remove.tap()
        XCTAssertTrue(app.staticTexts["Take or choose a photo"].waitForExistence(timeout: 5) || app.buttons["photo-pick"].label.hasPrefix("Take or choose a photo"), "Remove did not take the photo away")
        XCTAssertFalse(app.images["log-photo"].exists)

        // Barcode, Label, Again and Numbers: at this size the four do not fit a row, so two by two, as the
        // page puts them on a phone, Barcode and Label over Again and Numbers.
        let numbers = app.buttons["Numbers: enter the numbers myself"]
        reach(numbers, app)
        snap("log-routes-larger-text", after: 1)
        twoByTwo(
            app.buttons["Barcode: scan a packaged food"], app.buttons["Label: read a Nutrition Facts label from a photo"],
            app.buttons["Again: log a past meal again"], numbers
        )
    }

    /// The weight row at the accessibility sizes (#365): the field and the unit menu stack, and the box
    /// takes the height they need, so nothing runs out of it or over the heading under it. Checked at
    /// AccessibilityL and at the largest size, AccessibilityXXXL.
    @MainActor
    func testTheWeightRowInLargerText() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        for (size, name) in [("AccessibilityL", "log-weight-accessibility-l"), ("AccessibilityXXXL", "log-weight-accessibility-xxxl")] {
            let app = launchApp(
                server, token: token, environment: [photoSetting: "1"],
                // `-weightUnit oz` is the unit the phone is said to have kept (`FoodWeight.unitKey`): a launch
                // argument is read through UserDefaults for this launch and saved nowhere, so the test starts
                // on ounces whatever an earlier test chose.
                arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory\(size)", "-weightUnit", "oz"]
            )
            XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
            app.buttons["Log a food"].tap()
            XCTAssertTrue(app.textFields["log-weight"].waitForExistence(timeout: 10))
            let field = app.textFields["log-weight"]
            let unit = app.descendants(matching: .any)["log-unit"].firstMatch
            nudgeTo(unit, app)
            pause(1)
            XCTAssertGreaterThan(unit.frame.minY, field.frame.maxY - 1, "the unit menu is not under the field")
            // Tappable is not enough: a control under the foot bar answers `isHittable` too.
            let bar = app.descendants(matching: .any)["log-composebar"].firstMatch
            XCTAssertTrue(bar.exists, "the foot bar was not found")
            XCTAssertLessThanOrEqual(unit.frame.maxY, bar.frame.minY, "the unit menu is under the foot bar: \(unit.frame), the bar \(bar.frame)")
            // VoiceOver says what is chosen: the Picker's element said "Unit of weight, oz (ounces)".
            XCTAssertTrue(says(unit, "oz (ounces)"), "the unit menu does not say its unit: \(unit.label), \(String(describing: unit.value))")
            snap(name)
            if size == "AccessibilityL" {
                // Choosing a unit works at these sizes, and the element then says it. Choosing saves the unit
                // on the phone, so it ends on ounces, which is also what other tests in this class choose
                // for themselves.
                chooseUnit("g (grams)", app)
                XCTAssertTrue(says(unit, "g (grams)"), "the unit menu still says: \(unit.label), \(String(describing: unit.value))")
                chooseUnit("oz (ounces)", app)
                XCTAssertTrue(says(unit, "oz (ounces)"), "the unit did not go back to ounces: \(unit.label), \(String(describing: unit.value))")
            }
            app.terminate()
        }
    }

    /// The largest text size, AccessibilityXXXL. The parts of the day go one under the other, each the
    /// width of the page with its word whole (in a row of four they were cut to "Br...", "Lu..."). Nothing
    /// pinned at the foot covers more than a quarter of the screen: "Estimate with AI" and what is left come
    /// at the end of the page, where pinned they took about two fifths of the screen. Each way in is scrolled
    /// to in turn and is then on the screen with nothing over it.
    @MainActor
    func testTheLargestTextSize() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        let app = launchApp(
            server, token: token,
            arguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        )

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let chips = ["Breakfast", "Lunch", "Dinner", "Snacks"].map { app.buttons[$0] }
        let shown = chips[0].waitForExistence(timeout: 10)
        snap("log-largest-text-top", after: 1)
        XCTAssertTrue(shown, "the Log screen did not open")
        let screen = app.windows.firstMatch.frame
        // The frames below are read once the screen has slid all the way in.
        XCTAssertTrue(waitFor { chips[0].isHittable && chips[0].frame.maxX <= screen.maxX }, "the Log screen did not settle: \(chips[0].frame)")
        let top = app.navigationBars["Log a food"].frame.maxY
        for (upper, lower) in zip(chips, chips.dropFirst()) {
            XCTAssertGreaterThanOrEqual(lower.frame.minY, upper.frame.maxY, "\(lower.label) is not under \(upper.label): \(lower.frame), \(upper.frame)")
        }
        for chip in chips {
            XCTAssertGreaterThan(chip.frame.width, screen.width * 0.8, "\(chip.label) is not the width of the page: \(chip.frame)")
            // `SlotChooser`'s 6 points at each side of the word.
            checkWordsAreWhole(chip, style: .callout, at: .accessibilityExtraExtraExtraLarge, padding: 12, app)
        }
        let bar = app.descendants(matching: .any)["log-composebar"].firstMatch
        XCTAssertTrue(bar.exists, "the foot bar was not found")
        let covered = max(0, screen.maxY - bar.frame.minY)
        XCTAssertLessThanOrEqual(covered, screen.height / 4, "the foot bar covers \(covered) of the screen's \(screen.height) points: \(bar.frame)")

        // Each way in, scrolled to from above: on the screen, under the title and above the bar wherever
        // the bar is. Tappable is not enough: a button under the bar answers `isHittable` too.
        let ways = [
            app.buttons["Barcode: scan a packaged food"], app.buttons["Label: read a Nutrition Facts label from a photo"],
            app.buttons["Again: log a past meal again"], app.buttons["Numbers: enter the numbers myself"],
        ]
        for (index, way) in ways.enumerated() {
            nudgeTo(way, app)
            if index == 0 { snap("log-largest-text-ways", after: 1) }
            let floor = min(bar.frame.minY, screen.maxY)
            XCTAssertGreaterThanOrEqual(way.frame.minY, top, "\(way.label) is under the title: \(way.frame)")
            XCTAssertLessThanOrEqual(way.frame.maxY, floor, "\(way.label) cannot be scrolled clear of the foot bar: \(way.frame), the bar \(bar.frame)")
        }

        // The end of the page: "Estimate with AI" and what is left, on the screen.
        let left = app.staticTexts["3 of 3 free AI uses left this month."]
        nudgeTo(left, app)
        snap("log-largest-text-end", after: 1)
        let estimate = app.buttons["Estimate with AI"]
        XCTAssertGreaterThanOrEqual(estimate.frame.minY, top, "Estimate with AI is under the title: \(estimate.frame)")
        XCTAssertLessThanOrEqual(left.frame.maxY, screen.maxY, "what is left is below the screen: \(left.frame)")
        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200"])
    }

    /// A photo that cannot be had is said where it is seen at once, with no scrolling: a file the phone cannot
    /// open, then the camera turned off for the app. At the accessibility text sizes it is under the photo, and
    /// at the default size in the bar at the foot.
    @MainActor
    func testAPhotosFailureIsSeenAtOnce() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        let sizes: [(name: String, size: UIContentSizeCategory?)] = [
            ("default", nil), ("accessibility-l", .accessibilityLarge), ("accessibility-xxxl", .accessibilityExtraExtraExtraLarge),
        ]
        let cannotOpen = "This phone could not open that photo."
        let cameraOff = "The camera is turned off for Snap and Log. Turn it on in Settings, under Privacy & Security, Camera, or choose a photo instead."
        for (name, size) in sizes {
            let app = launchApp(
                server, token: token, environment: [photoSetting: "fail"],
                arguments: size.map { ["-UIPreferredContentSizeCategoryName", $0.rawValue] } ?? []
            )
            XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
            app.buttons["Log a food"].tap()
            let pick = app.buttons["photo-pick"]
            XCTAssertTrue(pick.waitForExistence(timeout: 10), "the Log screen did not open")
            let bar = app.descendants(matching: .any)["log-composebar"].firstMatch
            for (way, words, picture) in [("Choose a photo", cannotOpen, "cannot-open"), ("Take a photo", cameraOff, "camera-off")] {
                nudgeTo(pick, app)
                pick.tap()
                XCTAssertTrue(app.buttons[way].waitForExistence(timeout: 5), "the target did not ask camera or library")
                app.buttons[way].tap()
                let line = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
                let seen = waitFor { line.exists && self.isInSight(line, app) }
                snap("log-photo-\(picture)-\(name)", after: 1)
                XCTAssertTrue(seen, "\(words) is not on the screen at \(name): \(line.exists ? "\(line.frame)" : "not there")")
                if let size {
                    checkWordsAreWhole(line, at: size, app)
                    XCTAssertGreaterThanOrEqual(line.frame.minY, pick.frame.maxY, "\(words) is not under the photo at \(name)")
                } else {
                    XCTAssertGreaterThanOrEqual(line.frame.minY, bar.frame.minY - 1, "\(words) is not in the bar at the foot")
                }
            }
            XCTAssertFalse(app.staticTexts[cannotOpen].exists, "the first failure is still said at \(name)")
            app.terminate()
        }
    }

    /// Whether `line` is on the screen under the title: all of it, or, when it is nearly as tall as the space
    /// there or taller, enough of it to fill four fifths of that space.
    @MainActor
    private func isInSight(_ line: XCUIElement, _ app: XCUIApplication) -> Bool {
        let top = app.navigationBars["Log a food"].frame.maxY
        let foot = app.windows.firstMatch.frame.maxY
        let frame = line.frame
        let shown = min(frame.maxY, foot) - max(frame.minY, top)
        return shown >= min(frame.height, (foot - top) * 0.8) - 1
    }

    /// The Log screen's four ways two by two: Barcode and Label in a row, over Again and Numbers in a row, of
    /// one width each, so every word has its line ("Numbers" was broken over two in a row of four).
    @MainActor
    private func twoByTwo(_ barcode: XCUIElement, _ label: XCUIElement, _ again: XCUIElement, _ numbers: XCUIElement) {
        XCTAssertEqual(barcode.frame.midY, label.frame.midY, accuracy: 1, "Barcode and Label are not in a row")
        XCTAssertEqual(again.frame.midY, numbers.frame.midY, accuracy: 1, "Again and Numbers are not in a row")
        XCTAssertLessThan(barcode.frame.maxY, again.frame.minY, "Again and Numbers are not under Barcode and Label")
        XCTAssertLessThan(barcode.frame.maxX, label.frame.minX, "Barcode is not before Label")
        XCTAssertLessThan(again.frame.maxX, numbers.frame.minX, "Again is not before Numbers")
        XCTAssertEqual(barcode.frame.minX, again.frame.minX, accuracy: 1, "Barcode and Again do not line up")
        for button in [label, again, numbers] {
            XCTAssertEqual(button.frame.width, barcode.frame.width, accuracy: 1, "\(button.label) is not as wide as Barcode")
        }
    }

    /// Scrolls in small slow drags until `element` can be tapped, clear of a bar pinned at the foot, or the
    /// page stops moving (its end: the element then stays where it is). Small, because at the largest text
    /// size `reach`'s full swipes have jumped over the element and back.
    ///
    /// Each drag is made in the page's left margin, where no control takes the touch. Made down the middle
    /// of the screen at AccessibilityXXXL, the drags stopped moving the page with the weight field lying under
    /// their start, so the page's end seemed reached with the ways in still below the screen (2026-12-21).
    /// Made in the right margin, some took hold of the scroll indicator, and dragging that up scrolls the page
    /// back up: 25 drags did not bring the unit menu into place (2026-12-23). Each moves the page nearly a fifth of
    /// the screen.
    @MainActor
    private func nudgeTo(_ element: XCUIElement, _ app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) is not there")
        let height = app.windows.firstMatch.frame.height
        var last = element.frame.midY
        for step in 0..<25 {
            if element.isHittable, element.frame.midY > height * 0.15, element.frame.midY < height * 0.5 { return }
            let up = element.frame.midY >= height * 0.5
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: up ? 0.45 : 0.25))
            let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: up ? 0.25 : 0.45))
            from.press(forDuration: 0.1, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.3)
            // The page did not move: the end of it. Fine if the element can be tapped there.
            if step > 0, abs(element.frame.midY - last) < 2 {
                XCTAssertTrue(element.isHittable, "\(element) is not tappable at the end of the page")
                return
            }
            last = element.frame.midY
        }
        XCTFail("\(element) could not be scrolled to")
    }

    /// The empty screen: the part of the day from the clock, the photo target, the words and the weight,
    /// Barcode, Label and Numbers, and what is left. With nothing entered, Estimate sends nothing. Back is Today, loaded again.
    @MainActor
    func testTheEmptyLogScreen() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-monthly.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let shown = app.buttons["Estimate with AI"].waitForExistence(timeout: 10)
        snap("log-empty", after: 1)
        XCTAssertTrue(shown, "the Log screen did not open")
        XCTAssertTrue(app.navigationBars["Log a food"].exists)
        XCTAssertTrue(app.staticTexts["3 of 3 free AI uses left this month."].exists, "what is left is not said")
        XCTAssertTrue(app.buttons["photo-pick"].exists)
        // Barcode, Label, Again and Numbers, in the page's order. On this phone the four do not fit one
        // row with every word on one line, so two by two, as the page puts them on a phone.
        let barcode = app.buttons["Barcode: scan a packaged food"]
        let label = app.buttons["Label: read a Nutrition Facts label from a photo"]
        let again = app.buttons["Again: log a past meal again"]
        let numbers = app.buttons["Numbers: enter the numbers myself"]
        XCTAssertTrue(label.exists)
        XCTAssertTrue(again.exists)
        XCTAssertTrue(numbers.exists)
        twoByTwo(barcode, label, again, numbers)
        XCTAssertEqual(parts.values.filter { app.buttons[$0].isSelected }.count, 1, "not one part of the day is pressed")
        XCTAssertFalse(app.staticTexts["saving-to-day"].exists, "a meal logged on today names its day")

        // Nothing to send: it is said under the words, the cursor goes to them (typing with no element
        // named lands there), and nothing is sent.
        app.buttons["Estimate with AI"].tap()
        let words = field(app, "log-words")
        let missing = app.staticTexts["Type what the meal was, or add a photo."]
        assertSaidInSight(missing, app)
        snap("log-words-missing", after: 1)
        XCTAssertLessThan(missing.frame.maxY, app.buttons["Estimate with AI"].frame.minY, "it is under the foot bar")
        XCTAssertTrue(waitForFocus(words), "the words were not given the cursor")
        app.typeText("egg")
        XCTAssertTrue(waitFor { words.value as? String == "egg" }, "the words hold \(String(describing: words.value))")
        XCTAssertTrue(waitFor { !missing.exists }, "still said of words that are typed")
        XCTAssertTrue(server.requests("POST", "/api/analyze").isEmpty, "an empty estimate was sent")

        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")
        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/days/\(today) 200"])
    }

    /// From a part's "+ Add": a photo, words and a weight in ounces; the screen scrolled, the photo under
    /// an opaque title bar; estimated (the busy screen caught), with no way back while it is out; checked
    /// in the editor with the photo, where Back asks before the estimate is thrown away and no swipe leaves;
    /// and saved. Today then has the meal, with its photo.
    @MainActor
    func testAPhotoAndWordsAreEstimatedAndSaved() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer(
            "GET", "/api/me",
            try .fixture("me-monthly.json", scenario: answers), try .fixture("me-monthly-after.json", scenario: answers)
        )
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-empty.json", scenario: answers), try .fixture("day-after-log.json", scenario: answers)
        )
        // Held back long enough for two swipes while it is out.
        server.answer("POST", "/api/analyze", try .fixture("estimate-photo.json", scenario: answers).delayed(by: 9))
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: answers))
        let app = launchApp(server, token: token, environment: [photoSetting: "1"])

        XCTAssertTrue(app.buttons["Dinner: log a food"].waitForExistence(timeout: 30))
        app.buttons["Dinner: log a food"].tap()
        XCTAssertTrue(app.buttons["photo-pick"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Dinner"].isSelected, "+ Add on Dinner did not press Dinner")

        // The target asks which, as a phone with a camera does; the test photo stands in for the library.
        app.buttons["photo-pick"].tap()
        XCTAssertTrue(app.buttons["Choose a photo"].waitForExistence(timeout: 5), "the target did not ask camera or library")
        XCTAssertTrue(app.buttons["Take a photo"].exists)
        snap("log-photo-question")
        app.buttons["Choose a photo"].tap()
        XCTAssertTrue(app.images["log-photo"].waitForExistence(timeout: 10), "the photo was not shown")
        XCTAssertTrue(app.buttons["Remove the photo"].exists)
        XCTAssertEqual(app.buttons["photo-pick"].label, "Change photo")
        snap("log-photo-chosen", after: 1)
        type("Salmon with rice, roasted asparagus", into: field(app, "log-words"), app)
        type("14.1", into: app.textFields["log-weight"], app)
        chooseUnit("oz (ounces)", app)
        XCTAssertTrue(app.staticTexts["= 399.73 g will be sent"].waitForExistence(timeout: 5), "the grams to be sent are not said")
        snap("log-photo-and-words", after: 1)

        // Scrolled, the photo goes under the title bar, which is the page's own colour, so the title stays
        // readable (the review of #326: the photo showed through it).
        app.swipeUp()
        snap("log-scrolled-photo", after: 1)
        XCTAssertTrue(app.navigationBars["Log a food"].exists)

        app.buttons["Estimate with AI"].tap()
        // The overlay's words may be read together with its spinner, so they are matched within its label.
        let busy = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Estimating your meal")).firstMatch
        let covered = busy.waitForExistence(timeout: 5)
        snap("log-estimating")
        XCTAssertTrue(covered, "no busy screen while the estimate was out")
        let back = app.navigationBars["Log a food"].buttons.firstMatch
        XCTAssertTrue(waitFor { busy.exists && !(back.exists && back.isHittable) }, "Back could be pressed while the estimate was out")
        // Neither swipe back leaves while it is out.
        swipeBackFromTheEdge(app)
        swipeBackInThePage(app)
        pause(1)
        XCTAssertTrue(app.navigationBars["Log a food"].exists, "a swipe left the Log screen while the estimate was out")

        let editor = app.navigationBars["Check the estimate"].waitForExistence(timeout: 15)
        snap("log-estimate-in-editor", after: 1)
        XCTAssertTrue(editor, "the estimate did not open in the editor")
        XCTAssertTrue(waitFor { app.images["meal-photo"].exists }, "the editor does not show the photo")
        XCTAssertEqual(app.textFields["meal-title"].value as? String, "Salmon, rice and asparagus")
        XCTAssertTrue(app.staticTexts["AI confidence: medium"].exists)
        XCTAssertTrue(app.staticTexts["555 kcal · P 37 g · C 49 g · F 23 g"].exists)
        XCTAssertTrue(app.buttons["Dinner"].isSelected, "the part of the day did not carry to the editor")

        // Back asks before the estimate is thrown away; "Keep editing" stays.
        app.navigationBars["Check the estimate"].buttons["Back"].tap()
        let question = app.alerts["Discard this estimate?"]
        let questionShown = question.waitForExistence(timeout: 5)
        snap("log-discard-estimate", after: 1)
        XCTAssertTrue(questionShown, "Back did not ask before throwing the estimate away")
        XCTAssertTrue(question.buttons["Discard"].exists)
        question.buttons["Keep editing"].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Check the estimate"].exists, "Keep editing left the estimate")
        // Neither swipe back throws it away.
        swipeBackFromTheEdge(app)
        pause(1)
        XCTAssertTrue(app.navigationBars["Check the estimate"].exists, "a swipe from the edge threw the estimate away")
        swipeBackInThePage(app)
        pause(1)
        XCTAssertTrue(app.navigationBars["Check the estimate"].exists, "a swipe in the page threw the estimate away")

        // What the estimate sent, once: the AI's copy of the photo, the words as typed, the grams; and after
        // it the account was asked for again, for what is left.
        XCTAssertEqual(server.requests("POST", "/api/analyze").count, 1, "the estimate was sent twice")
        let analyze = try XCTUnwrap(server.requests("POST", "/api/analyze").first)
        XCTAssertEqual(analyze.header("Content-Type"), "application/json")
        let asked = try XCTUnwrap(try JSONSerialization.jsonObject(with: analyze.body) as? [String: Any], analyze.bodyText)
        XCTAssertEqual(Set(asked.keys), ["image", "note", "weight_g"])
        try assertJPEG(asked["image"] as? String, "the photo sent to the AI")
        XCTAssertEqual(asked["note"] as? String, "Salmon with rice, roasted asparagus")
        XCTAssertEqual(asked["weight_g"] as? Double, 399.73)
        let order = server.requests.map { "\($0.method) \($0.path)" }
        let analyzed = try XCTUnwrap(order.firstIndex(of: "POST /api/analyze"))
        XCTAssertEqual(order.lastIndex(of: "GET /api/me"), analyzed + 1, "the account was not asked for again after the estimate")

        app.buttons["Save meal"].tap()
        let saved = app.buttons["meal-1"].waitForExistence(timeout: 10)
        _ = server.waitForRequest("GET", "/api/meals/1/thumb")
        snap("log-saved-today", after: 1)
        XCTAssertTrue(saved, "Today does not show the new meal")
        XCTAssertTrue(app.staticTexts["555 kcal"].exists)

        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let meal = try XCTUnwrap(try JSONSerialization.jsonObject(with: post.body) as? [String: Any], post.bodyText)
        XCTAssertEqual(Set(meal.keys), ["day", "items", "note", "slot", "source", "thumb", "title"])
        XCTAssertEqual(meal["day"] as? String, today)
        XCTAssertEqual(meal["slot"] as? String, "dinner")
        XCTAssertEqual(meal["source"] as? String, "photo")
        XCTAssertEqual(meal["title"] as? String, "Salmon, rice and asparagus")
        XCTAssertEqual(meal["note"] as? String, "Salmon with rice, roasted asparagus")
        let items = try XCTUnwrap(meal["items"] as? [[String: Any]])
        XCTAssertEqual(items.map { $0["name"] as? String }, ["Baked salmon fillet", "White rice", "Roasted asparagus", "Olive oil"])
        XCTAssertEqual(items[1]["protein_g"] as? Double, 4.3)
        XCTAssertEqual(items[3]["grams"] as? Double, 4.5)
        let thumb = try XCTUnwrap(meal["thumb"] as? String)
        XCTAssertLessThanOrEqual(thumb.count, 300_000, "the photo is over the server's limit for a meal's photo")
        try assertJPEG(thumb, "the meal's photo")
        XCTAssertLessThan(thumb.count, (asked["image"] as? String ?? "").count, "the meal keeps the AI's large copy, not the small one")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/analyze 200", "GET /api/me 200", "POST /api/meals 201",
            "GET /api/days/\(today) 200", "GET /api/meals/1/thumb?v=0Yv7Ab6ohFYKd4A- 200",
        ])
    }

    /// An admin, by words alone: refused first, everything kept and the server's words shown; then
    /// estimated, with the comparison of models, and saved with no photo, linked to that comparison as
    /// the website links it when the admin picks no other model. An admin has no allowance, so the
    /// account is not asked for again.
    @MainActor
    func testAnAdminsWordsAreRefusedThenEstimatedAndSaved() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-admin.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        server.answer(
            "POST", "/api/analyze",
            try .fixture("estimate-spend-limit.json", scenario: answers), try .fixture("estimate-admin-words.json", scenario: answers)
        )
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let words = field(app, "log-words")
        type("two scrambled eggs on toast", into: words, app)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "AI uses left this month.")).firstMatch.exists)
        app.buttons["Estimate with AI"].tap()

        let said = "The AI is unavailable right now. You can still enter the meal by hand."
        let refused = app.staticTexts[said].waitForExistence(timeout: 10)
        snap("log-refused", after: 1)
        XCTAssertTrue(refused, "the refusal was not shown in the server's words")
        XCTAssertTrue(app.navigationBars["Log a food"].exists, "a refusal left the Log screen")
        XCTAssertEqual(words.value as? String, "two scrambled eggs on toast", "the words were not kept")

        app.buttons["Estimate with AI"].tap()
        XCTAssertTrue(app.navigationBars["Check the estimate"].waitForExistence(timeout: 10), "the estimate did not open in the editor")
        XCTAssertFalse(app.images["meal-photo"].exists, "an estimate from words shows a photo")
        XCTAssertEqual(app.textFields["meal-title"].value as? String, "Scrambled eggs on toast")
        app.buttons["Save meal"].tap()
        XCTAssertTrue(app.navigationBars["Check the estimate"].waitForNonExistence(timeout: 10), "Save did not come back to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        let analyses = server.requests("POST", "/api/analyze")
        XCTAssertEqual(analyses.count, 2)
        XCTAssertEqual(analyses.map(\.bodyText), Array(repeating: #"{"image":null,"note":"two scrambled eggs on toast"}"#, count: 2))
        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let meal = try XCTUnwrap(try JSONSerialization.jsonObject(with: post.body) as? [String: Any], post.bodyText)
        XCTAssertEqual(meal["source"] as? String, "manual", "an estimate from words alone saves as typed in")
        XCTAssertTrue(meal["thumb"] is NSNull, "an estimate from words alone saves no photo")
        XCTAssertEqual(meal["comparison_id"] as? Int, 2)
        XCTAssertEqual(meal["picked_model"] as? String, "claude-opus-5-5")
        XCTAssertEqual(meal["day"] as? String, today)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/analyze 503", "POST /api/analyze 200", "POST /api/meals 201",
            "GET /api/days/\(today) 200",
        ])
    }

    /// An account made with open sign-up and no confirmed address: the website's notice where the photo
    /// and words would be, worded for what this server can do, and Numbers still there.
    @MainActor
    func testTheAIIsLockedUntilTheAddressIsConfirmed() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-needs-email.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        server.answer("GET", "/api/config", try .fixture("config.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let how = "It needs a confirmed email address first. In Settings, add your email address and open the link we send to it."
        let locked = app.staticTexts[how].waitForExistence(timeout: 10)
        snap("log-ai-locked", after: 1)
        XCTAssertTrue(locked, "the locked notice was not shown")
        XCTAssertTrue(app.staticTexts["The AI is not on for this account yet"].exists)
        XCTAssertTrue(app.staticTexts["Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again."].exists)
        XCTAssertFalse(app.buttons["Estimate with AI"].exists)
        XCTAssertFalse(app.buttons["photo-pick"].exists)
        XCTAssertTrue(app.buttons["Numbers: enter the numbers myself"].exists)

        XCTAssertNotNil(server.waitForRequest("GET", "/api/config"), "the config was not asked for")
        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/config 200"])
    }

    /// A seat holder with none of today's uses left: the website's notice, with when they come back in
    /// the phone's time; then Numbers opens an empty meal, which is saved on that day and part.
    @MainActor
    func testNoUsesLeftTodayThenNumbers() throws {
        let server = try startServer(answers)
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-seat-none-left.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        server.answer("POST", "/api/meals", try .fixture("meal-saved-new.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 30))
        app.buttons["Log a food"].tap()
        let out = app.staticTexts["No AI uses left for now"].waitForExistence(timeout: 10)
        snap("log-none-left", after: 1)
        XCTAssertTrue(out, "the notice for no uses left was not shown")
        let comeBack = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "You have used all 10 of today's AI uses. More come on "))
        XCTAssertTrue(comeBack.firstMatch.exists, "when the uses come back is not said")
        XCTAssertFalse(comeBack.firstMatch.label.contains("{date}"), comeBack.firstMatch.label)
        XCTAssertTrue(app.staticTexts["Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again."].exists)
        XCTAssertFalse(app.buttons["Estimate with AI"].exists)
        let pressed = try XCTUnwrap(parts.first { app.buttons[$0.value].isSelected }?.key, "no part of the day is pressed")

        app.buttons["Numbers: enter the numbers myself"].tap()
        let editor = app.navigationBars["New meal"].waitForExistence(timeout: 10)
        snap("log-numbers-editor", after: 1)
        XCTAssertTrue(editor, "Numbers did not open the editor")
        // An empty field reads as its placeholder.
        let name = app.textFields["meal-title"].value as? String ?? ""
        XCTAssertTrue(name.isEmpty || name == app.textFields["meal-title"].placeholderValue, name)
        XCTAssertTrue(app.staticTexts["0 kcal · P 0 g · C 0 g · F 0 g"].exists)
        XCTAssertFalse(app.buttons["Delete meal"].exists, "a new meal can be deleted")

        type("Banana", into: app.textFields["food-0-name"], app)
        // The cursor after the "0" the empty food starts with, the 0 out and 105 in.
        let kcal = app.textFields["food-0-kcal"]
        kcal.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        kcal.typeText(XCUIKeyboardKey.delete.rawValue + "105")
        XCTAssertTrue(waitFor { kcal.value as? String == "105" }, "the calories hold \(String(describing: kcal.value))")
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }

        // Something typed: Back asks first, and "Keep editing" keeps it.
        app.navigationBars["New meal"].buttons["Back"].tap()
        let question = app.alerts["Discard this meal?"]
        XCTAssertTrue(question.waitForExistence(timeout: 5), "Back did not ask before throwing a typed meal away")
        question.buttons["Keep editing"].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 5))
        XCTAssertEqual(kcal.value as? String, "105", "Keep editing lost what was typed")
        app.buttons["Save meal"].tap()
        XCTAssertTrue(app.navigationBars["New meal"].waitForNonExistence(timeout: 10), "Save did not come back to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back on Today, the day was not loaded again")

        let post = try XCTUnwrap(server.requests("POST", "/api/meals").first)
        let meal = try XCTUnwrap(try JSONSerialization.jsonObject(with: post.body) as? [String: Any], post.bodyText)
        XCTAssertEqual(meal["day"] as? String, today)
        XCTAssertEqual(meal["slot"] as? String, pressed)
        XCTAssertEqual(meal["source"] as? String, "manual")
        XCTAssertEqual(meal["title"] as? String, "Banana")
        XCTAssertTrue(meal["thumb"] is NSNull)
        let items = try XCTUnwrap(meal["items"] as? [[String: Any]])
        XCTAssertEqual(items.first?["calories"] as? Double, 105)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/meals 201", "GET /api/days/\(today) 200",
        ])
    }

    // MARK: Helpers

    /// A field by its identifier: a text field that grows with its text (`axis: .vertical`) may be shown
    /// to the tests as a text view.
    @MainActor
    private func field(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let asField = app.textFields[id]
        if asField.waitForExistence(timeout: 5) { return asField }
        return app.textViews[id]
    }

    /// Types into the field, then puts the keyboard away with its Done button.
    @MainActor
    private func type(_ text: String, into field: XCUIElement, _ app: XCUIApplication) {
        XCTAssertTrue(field.waitForExistence(timeout: 5), "no field \(field)")
        field.tap()
        typeAndWait(text, into: field)
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    /// Whether the element's label or value says `text`.
    @MainActor
    private func says(_ element: XCUIElement, _ text: String) -> Bool {
        waitFor(timeout: 5) { element.label.contains(text) || (element.value as? String)?.contains(text) == true }
    }

    /// Chooses a unit of weight from the menu beside the weight. The menu's choices are buttons or menu
    /// items, as iOS shows them.
    @MainActor
    private func chooseUnit(_ unit: String, _ app: XCUIApplication) {
        let menu = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label CONTAINS %@", "log-unit", "(grams)")).firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "no unit of weight to choose")
        menu.tap()
        let asButton = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", unit, "log-unit")).firstMatch
        let asItem = app.menuItems[unit]
        XCTAssertTrue(waitFor(timeout: 5) { asButton.exists || asItem.exists }, "the units did not open")
        (asItem.exists ? asItem : asButton).tap()
    }

    /// The text is a JPEG data URL whose bytes are a JPEG.
    private func assertJPEG(_ text: String?, _ what: String) throws {
        let url = try XCTUnwrap(text, "\(what) was not sent")
        let prefix = "data:image/jpeg;base64,"
        XCTAssertTrue(url.hasPrefix(prefix), "\(what) is not a JPEG data URL")
        let bytes = try XCTUnwrap(Data(base64Encoded: String(url.dropFirst(prefix.count))), "\(what) is not base64")
        XCTAssertEqual(Array(bytes.prefix(3)), [0xFF, 0xD8, 0xFF], "\(what) is not a JPEG")
    }
}
