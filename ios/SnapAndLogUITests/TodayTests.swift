import XCTest

/// Today and the meal editor (TodayView, MealEditorView), on the real server's answers kept in
/// Fixtures/today-answers, today-plan-answers and today-signed-in (docs/ios.md, "Today and the meal editor").
///
/// The app asks for the phone's own date, so each test works out today and yesterday as the app does and
/// answers those days with the fixtures; the answers inside still say the day they were printed on,
/// 2026-12-08 or 2026-12-22, which the app does not read. A meal keeps its own day: an edited meal is sent with it.
final class TodayTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "today-answers"
    private let lunchPhoto = "/api/meals/2/thumb?v=qdrMrs1o5EbXYHDM"

    /// A failed load says why and offers Try again, which asks for the account too; then an empty day; "Log
    /// a food" opens the Log screen, and back from it the day is loaded again.
    @MainActor
    func testAnEmptyDayAfterAFailedLoad() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer(
            "GET", "/api/days/\(today)",
            .json(#"{"error":"The server is busy. Try again in a few seconds."}"#, status: 503),
            try .fixture("day-empty.json", scenario: answers)
        )
        let app = launchApp(server, token: token)

        let offered = app.buttons["Try again"].waitForExistence(timeout: 30)
        snap("today-load-failed")
        XCTAssertTrue(offered, "a failed load offered no Try again")
        XCTAssertTrue(app.staticTexts["The server is busy. Try again in a few seconds."].exists)

        app.buttons["Try again"].tap()
        let empty = app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10)
        snap("today-empty")
        XCTAssertTrue(empty, "the empty day was not shown")
        XCTAssertTrue(app.staticTexts["Today"].exists)
        XCTAssertTrue(app.staticTexts["0 kcal"].exists)
        XCTAssertTrue(app.staticTexts["2,000 left of 2,000"].exists)
        XCTAssertTrue(app.staticTexts["120 g protein left of 120 g"].exists)
        for part in ["Breakfast", "Lunch", "Dinner", "Snacks"] {
            XCTAssertTrue(app.buttons["\(part): log a food"].exists, part)
        }
        XCTAssertFalse(app.buttons["Next day"].isEnabled, "a day after today can be asked for")

        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 5), "Log a food showed nothing")
        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 5), "Back did not come to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 3 }, "back on Today, the day was not loaded again")

        XCTAssertEqual(sent(server).sorted(), [
            "GET /api/days/\(today) 200", "GET /api/days/\(today) 200", "GET /api/days/\(today) 503",
            "GET /api/me 200", "GET /api/me 200",
        ])
        XCTAssertTrue(server.requests.allSatisfy { $0.header("Authorization") == "Bearer \(token)" })
    }

    /// Meals in three parts of the day, under the goal, the lunch with its photo; a pull loads it again.
    @MainActor
    func testADayUnderItsGoal() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-under.json", scenario: answers))
        let app = launchApp(server, token: token)

        let shown = app.buttons["meal-2"].waitForExistence(timeout: 30)
        let photo = server.waitForRequest("GET", "/api/meals/2/thumb")
        pause(1) // for the photo to be drawn
        snap("today-under-goal")
        XCTAssertTrue(shown, "the day's meals were not shown")
        XCTAssertTrue(app.staticTexts["804 kcal"].exists)
        XCTAssertTrue(app.staticTexts["1,196 left of 2,000"].exists)
        XCTAssertTrue(app.staticTexts["59 g protein left of 120 g"].exists)
        XCTAssertFalse(app.staticTexts["plan-line"].exists, "a line about a calculated goal with no plan")
        XCTAssertFalse(app.staticTexts["ai-notice"].exists, "a message about AI uses the server did not send")
        XCTAssertTrue(app.buttons["meal-1"].exists && app.buttons["meal-3"].exists)
        XCTAssertTrue(app.buttons["Dinner: log a food"].exists)

        // The photo is asked for at its tagged address, with the session's token.
        let thumb = try XCTUnwrap(photo, "Today asked for no photo")
        XCTAssertEqual(thumb.target, lunchPhoto)
        XCTAssertEqual(thumb.header("Authorization"), "Bearer \(token)")
        XCTAssertNotNil(thumb.header("Snaplog-App-Version"))

        // Pulled down from the top, the day is asked for again, and the account with it.
        let top = app.scrollViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
        top.press(forDuration: 0.1, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 400)))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "a pull did not load the day again")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/me").count == 2 }, "a pull did not ask for the account again")

        XCTAssertEqual(sent(server).sorted(), [
            "GET /api/days/\(today) 200", "GET /api/days/\(today) 200", "GET /api/me 200", "GET /api/me 200",
            "GET \(lunchPhoto) 200",
        ])
    }

    /// The day before, over its goal, with an entry from before the parts of the day; "Log a food" there
    /// says the meal will be saved to that day; then back to today.
    @MainActor
    func testADayOverItsGoal() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        let yesterday = Self.day(-1)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-under.json", scenario: answers))
        server.answer("GET", "/api/days/\(yesterday)", try .fixture("day-over.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 30))
        app.buttons["Previous day"].tap()
        let shown = app.buttons["meal-7"].waitForExistence(timeout: 10)
        _ = server.waitForRequest("GET", "/api/meals/5/thumb")
        pause(1)
        snap("today-over-goal")
        XCTAssertTrue(shown, "the day before was not shown")
        XCTAssertTrue(app.staticTexts["Yesterday"].exists)
        XCTAssertTrue(app.staticTexts["2,713 kcal"].exists)
        XCTAssertTrue(app.staticTexts["713 over your 2,000 goal"].exists)
        XCTAssertTrue(app.staticTexts["6 g protein left of 120 g"].exists)
        XCTAssertTrue(app.buttons["Next day"].isEnabled)

        // A meal logged from here goes on the day before, so the Log screen says so, as the phone writes
        // the date (the website says nothing).
        app.buttons["Log a food"].tap()
        let line = app.staticTexts["saving-to-day"]
        let named = line.waitForExistence(timeout: 10)
        pause(1)
        snap("log-saving-to-yesterday")
        XCTAssertTrue(named, "the Log screen on yesterday does not say which day")
        let date = try XCTUnwrap(Calendar(identifier: .gregorian).date(byAdding: .day, value: -1, to: Date()))
        XCTAssertEqual(line.label, "Saving to \(date.formatted(.dateTime.weekday(.wide).month(.wide).day()))")
        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["meal-7"].waitForExistence(timeout: 10), "Back did not come to the day before")

        app.buttons["Back to today"].tap()
        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 10), "Back to today did not show today")
        XCTAssertTrue(app.staticTexts["Today"].exists)

        // The lunch's photo is kept, so coming back asks for it no more.
        XCTAssertEqual(sent(server).sorted(), [
            "GET /api/days/\(today) 200", "GET /api/days/\(today) 200", "GET /api/days/\(yesterday) 200",
            "GET /api/days/\(yesterday) 200", "GET /api/me 200", "GET \(lunchPhoto) 200",
            "GET /api/meals/5/thumb?v=qdrMrs1o5EbXYHDM 200",
        ].sorted())
    }

    /// Leaving the editor of a saved meal: with no edits, either swipe back goes straight back, as the
    /// system's Back does; edited, neither swipe leaves and Back asks, "Discard your changes?"; Discard
    /// goes back without saving.
    @MainActor
    func testLeavingAnEditedMealAsksFirst() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-under.json", scenario: answers))
        let app = launchApp(server, token: token)
        let lunch = app.buttons["meal-2"]
        let editor = app.navigationBars["Edit meal"]
        XCTAssertTrue(lunch.waitForExistence(timeout: 30))

        // Nothing to lose: both swipes go back. This also shows the test's swipes are ones iOS acts on.
        lunch.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        swipeBackFromTheEdge(app)
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5), "a swipe from the edge did not go back from an unedited meal")
        XCTAssertTrue(lunch.waitForExistence(timeout: 10))
        lunch.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        swipeBackInThePage(app)
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5), "a swipe in the page did not go back from an unedited meal")
        XCTAssertTrue(lunch.waitForExistence(timeout: 10))

        // Edited: neither swipe leaves, and Back asks.
        lunch.tap()
        let title = app.textFields["meal-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        typeAndWait(" on rye", into: title, holding: (title.value as? String ?? "") + " on rye")
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
        swipeBackFromTheEdge(app)
        pause(1)
        XCTAssertTrue(editor.exists, "a swipe from the edge left an edited meal")
        swipeBackInThePage(app)
        pause(1)
        XCTAssertTrue(editor.exists, "a swipe in the page left an edited meal")

        editor.buttons["Back"].tap()
        let question = app.alerts["Discard your changes?"]
        let asked = question.waitForExistence(timeout: 5)
        pause(1)
        snap("meal-discard-changes")
        XCTAssertTrue(asked, "Back did not ask before throwing the edits away")
        question.buttons["Discard"].tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5), "Discard did not go back")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 4 }, "back on Today, the day was not loaded again")
        XCTAssertTrue(server.requests("PUT", "/api/meals/2").isEmpty, "Discard saved the meal")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET \(lunchPhoto) 200", "GET /api/days/\(today) 200",
            "GET /api/days/\(today) 200", "GET /api/days/\(today) 200",
        ])
    }

    /// The editor on the lunch, renamed and saved: what is sent, and Today loaded again.
    @MainActor
    func testEditingAMealSavesIt() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-under.json", scenario: answers), try .fixture("day-after-edit.json", scenario: answers)
        )
        server.answer("PUT", "/api/meals/2", try .fixture("meal-saved.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 30))
        app.buttons["meal-2"].tap()
        let title = app.textFields["meal-title"]
        let opened = title.waitForExistence(timeout: 10)
        pause(1)
        snap("meal-editor")
        XCTAssertTrue(opened, "the editor did not open")
        XCTAssertTrue(app.navigationBars["Edit meal"].exists)
        XCTAssertEqual(title.value as? String, "Turkey sandwich and an apple")
        // The photo whole, 320 by 240 pixels at the width of the page, not cropped to a square.
        let photo = app.images["meal-photo"]
        XCTAssertTrue(photo.waitForExistence(timeout: 5), "the editor does not show the photo")
        XCTAssertEqual(photo.frame.width / photo.frame.height, 4.0 / 3, accuracy: 0.02, "the photo is cropped: \(photo.frame)")
        XCTAssertGreaterThan(photo.frame.width, app.windows.firstMatch.frame.width * 0.85, "the photo is not the width of the page")
        XCTAssertTrue(app.staticTexts["451 kcal · P 34 g · C 55 g · F 11 g"].exists)
        XCTAssertTrue(app.buttons["Lunch"].isSelected, "the meal's part of the day is not the one pressed")

        // The cursor at the end of the name, the old name out and the new one in.
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        title.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 28) + "Turkey and Swiss on wheat")
        XCTAssertTrue(waitFor { title.value as? String == "Turkey and Swiss on wheat" }, "the name holds \(String(describing: title.value))")
        app.buttons["Save changes"].tap()

        let put = try XCTUnwrap(server.waitForRequest("PUT", "/api/meals/2"), "Save sent no PUT /api/meals/2")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "Today was not loaded again")
        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 10), "Today was not shown again")

        XCTAssertEqual(put.header("Content-Type"), "application/json")
        XCTAssertEqual(put.header("Authorization"), "Bearer \(token)")
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: put.body) as? [String: Any], put.bodyText)
        // No thumb: the photo is left as it is.
        XCTAssertEqual(Set(body.keys), ["day", "items", "note", "slot", "source", "title"])
        XCTAssertEqual(body["title"] as? String, "Turkey and Swiss on wheat")
        XCTAssertEqual(body["day"] as? String, "2026-12-08", "the meal's own day")
        XCTAssertEqual(body["slot"] as? String, "lunch")
        XCTAssertEqual(body["source"] as? String, "photo")
        XCTAssertEqual(body["note"] as? String, "Mustard, no mayo")
        let items = try XCTUnwrap(body["items"] as? [[String: Any]])
        XCTAssertEqual(items.map { $0["name"] as? String }, ["Whole wheat bread", "Turkey breast", "Swiss cheese", "Apple"])
        XCTAssertEqual(items[2]["protein_g"] as? Double, 7.5)
        XCTAssertEqual(items[2]["carbs_g"] as? Double, 0.4)
        XCTAssertEqual(items[3]["grams"] as? Double, 182)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET \(lunchPhoto) 200", "PUT /api/meals/2 200",
            "GET /api/days/\(today) 200",
        ])
    }

    /// The database is full: Today says so, and a save that adds a food is refused in the server's words.
    @MainActor
    func testARefusedSaveSaysWhy() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-full.json", scenario: answers))
        server.answer("PUT", "/api/meals/2", try .fixture("edit-full.json", scenario: answers))
        let app = launchApp(server, token: token)

        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 30))
        let full = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Snap and Log has run out of storage space, so new meals"))
        XCTAssertTrue(full.firstMatch.exists, "Today did not say the database is full")
        app.buttons["meal-2"].tap()
        XCTAssertTrue(app.textFields["meal-title"].waitForExistence(timeout: 10))

        let add = app.buttons["+ Add a food"]
        scrollAboveTheTotals(add, app)
        add.tap()
        let food = app.textFields["food-4-name"]
        XCTAssertTrue(food.waitForExistence(timeout: 5), "+ Add a food added no food")
        scrollAboveTheTotals(food, app)
        food.tap()
        typeAndWait("Pickle", into: food)
        app.buttons["Save changes"].tap()

        // Matched by a predicate: a query by subscript refuses a string over 128 characters.
        let said = "Snap and Log has run out of storage space, and this change would make the meal bigger. Save it with no more text, no more foods and no bigger photo than it had."
        let refused = app.staticTexts.matching(NSPredicate(format: "label == %@", said)).firstMatch.waitForExistence(timeout: 10)
        snap("meal-editor-refused")
        XCTAssertTrue(refused, "the refusal was not shown")
        XCTAssertTrue(app.navigationBars["Edit meal"].exists, "a refused save left the editor")

        let put = try XCTUnwrap(server.requests("PUT", "/api/meals/2").first)
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: put.body) as? [String: Any], put.bodyText)
        let items = try XCTUnwrap(body["items"] as? [[String: Any]])
        XCTAssertEqual(items.count, 5)
        XCTAssertEqual(items.last?["name"] as? String, "Pickle")
        XCTAssertEqual(items.last?["portion"] as? String, "")
        XCTAssertTrue(items.last?["grams"] is NSNull, "a food with no weight is sent with null")
        XCTAssertEqual(items.last?["calories"] as? Double, 0)

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET \(lunchPhoto) 200", "PUT /api/meals/2 507"])
    }

    /// Delete meal asks first (where the website does not), then deletes; the day without it.
    @MainActor
    func testDeletingAMeal() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = Self.day(0)
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-under.json", scenario: answers), try .fixture("day-after-delete.json", scenario: answers)
        )
        server.answer("DELETE", "/api/meals/3", try .fixture("meal-deleted.json", scenario: answers))
        let app = launchApp(server, token: token)

        let snack = app.buttons["meal-3"]
        XCTAssertTrue(snack.waitForExistence(timeout: 30))
        app.swipeUp()
        snack.tap()
        XCTAssertTrue(app.buttons["Delete meal"].waitForExistence(timeout: 10), "the editor of a saved meal has no Delete meal")
        app.buttons["Delete meal"].tap()

        // Nothing is sent until the question is answered; Cancel sends nothing at all.
        let asked = app.buttons["Delete"].waitForExistence(timeout: 5)
        pause(1) // for the question to finish coming up
        snap("meal-delete-confirm")
        XCTAssertTrue(asked, "Delete meal did not ask first")
        XCTAssertTrue(app.staticTexts["Delete this meal?"].exists)
        XCTAssertTrue(server.requests("DELETE", "/api/meals/3").isEmpty, "the meal was deleted before the question was answered")
        // iOS 26 shows the question as a popover over the button, with no Cancel: a tap outside it cancels.
        // The tap is in the page's left margin, where nothing else answers a tap.
        if app.buttons["Cancel"].exists {
            app.buttons["Cancel"].tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3)).tap()
        }
        XCTAssertTrue(app.buttons["Delete"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["Edit meal"].exists, "Cancel left the editor")
        XCTAssertTrue(server.requests("DELETE", "/api/meals/3").isEmpty, "Cancel deleted the meal")

        app.buttons["Delete meal"].tap()
        XCTAssertTrue(app.buttons["Delete"].waitForExistence(timeout: 5))
        app.buttons["Delete"].tap()

        let gone = snack.waitForNonExistence(timeout: 10)
        XCTAssertTrue(app.buttons["meal-2"].waitForExistence(timeout: 10))
        snap("today-after-delete")
        XCTAssertTrue(gone, "the deleted meal is still shown")

        let delete = try XCTUnwrap(server.requests("DELETE", "/api/meals/3").first)
        XCTAssertEqual(delete.body.count, 0)
        XCTAssertEqual(delete.header("Authorization"), "Bearer \(token)")
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET \(lunchPhoto) 200", "DELETE /api/meals/3 200",
            "GET /api/days/\(today) 200",
        ])
    }

    /// Back in the foreground the day shown is loaded again, and a meal tapped before that answer comes
    /// opens on the fresh copy: here the lunch, renamed on the website meanwhile. Saving the copy shown
    /// before the return would write its old foods over the newer edit (review of #325, follow-up 1).
    ///
    /// Two quick returns: the second comes while the first's load is out, so that load does not make the
    /// day fresh, and Today loads it again; a tap between them waits through both and opens once (review
    /// of #326, which found it dropped). Then a tap followed by "Log a food" before the day comes back:
    /// the Log screen stays, and the meal does not open over it. Then a tap followed by the Settings tab:
    /// back on Today, the meal has not opened.
    ///
    /// Each tap follows a request the app sent after it came back, so the app is known to be active and
    /// to have taken the return when the tap lands.
    @MainActor
    func testComingBackLoadsTheDayAgainAndOpensTheFreshCopy() throws {
        // Settings, visited at the end, asks for its AI estimates (settings-answers).
        let server = try startServer(answers, "today-signed-in", "settings-answers")
        let today = Self.day(0)
        // The first load after a return is held back long enough for a tap and a second return; every
        // later one for a few seconds.
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-under.json", scenario: answers),
            try .fixture("day-after-edit.json", scenario: answers).delayed(by: 10),
            try .fixture("day-after-edit.json", scenario: answers).delayed(by: 5)
        )
        // How many times the day has come back. Each return asks for the account too, answered at once.
        func daysAnswered() -> Int { server.answered.filter { $0.target == "/api/days/\(today)" }.count }
        let app = launchApp(server, token: token)
        let lunch = app.buttons["meal-2"]
        XCTAssertTrue(lunch.waitForExistence(timeout: 30))
        XCTAssertNotNil(server.waitForRequest("GET", "/api/meals/2/thumb"))

        // Away to the home screen and back, as when the person changes the meal on the website meanwhile.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 2 }, "back in the foreground, the day was not asked for again")

        // Tapped while that answer is on its way (it is not sent yet), so the card is still the old copy.
        XCTAssertEqual(daysAnswered(), 1, "the day came back before the meal could be tapped")
        lunch.tap()

        // Away and back again before the answer comes: the load out was asked for before this return, so
        // Today loads the day again, and the editor waits for that second load.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        XCTAssertEqual(daysAnswered(), 1, "the day came back before the second return")
        let title = app.textFields["meal-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 25), "the editor did not open")
        XCTAssertEqual(title.value as? String, "Turkey and Swiss on wheat", "the editor opened on the copy from before the return")
        XCTAssertEqual(server.requests("GET", "/api/days/\(today)").count, 3, "the second return did not load the day again")

        // Back on Today, which loads the day again: the tap opened its meal once, and does not open it again.
        app.navigationBars["Edit meal"].buttons.firstMatch.tap()
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 4 }, "back on Today, the day was not loaded again")
        XCTAssertTrue(waitFor(timeout: 10) { daysAnswered() == 4 }, "the day did not come back")
        pause(1)
        XCTAssertFalse(app.navigationBars["Edit meal"].exists, "the meal opened a second time")

        // A tap while the day is out of date, then "Log a food" before the day comes back: the Log screen stays.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 5 }, "back in the foreground, the day was not asked for again")
        XCTAssertEqual(daysAnswered(), 4, "the day came back before the meal could be tapped")
        lunch.tap()
        app.buttons["Log a food"].tap()
        XCTAssertTrue(app.navigationBars["Log a food"].waitForExistence(timeout: 5), "Log a food did not open")
        XCTAssertTrue(waitFor(timeout: 10) { daysAnswered() == 5 }, "the day did not come back")
        pause(1)
        XCTAssertTrue(app.navigationBars["Log a food"].exists, "the meal tapped before opened over the Log screen")
        XCTAssertFalse(app.navigationBars["Edit meal"].exists, "the meal tapped before opened over the Log screen")

        // The day five times, the account at launch and at each of the three returns, and the photo.
        XCTAssertEqual(
            sent(server).sorted(),
            Array(repeating: "GET /api/days/\(today) 200", count: 5) + Array(repeating: "GET /api/me 200", count: 4)
                + ["GET \(lunchPhoto) 200"]
        )

        // A tap while the day is out of date, then the Settings tab before the day comes back: back on
        // Today, the meal has not opened. (Today's tab coming back may load the day again; not counted.)
        app.navigationBars["Log a food"].buttons.firstMatch.tap()
        XCTAssertTrue(lunch.waitForExistence(timeout: 5), "Back from the Log screen did not come to Today")
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 6 }, "back on Today, the day was not loaded again")
        XCTAssertTrue(waitFor(timeout: 10) { daysAnswered() == 6 }, "the day did not come back")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(waitFor { [.runningBackground, .runningBackgroundSuspended].contains(app.state) }, "the app did not go to the background")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        XCTAssertTrue(waitFor { server.requests("GET", "/api/days/\(today)").count == 7 }, "back in the foreground, the day was not asked for again")
        XCTAssertEqual(daysAnswered(), 6, "the day came back before the meal could be tapped")
        lunch.tap()
        app.tabBars.buttons["Settings"].tap()
        // The day, and Settings' AI estimates.
        XCTAssertTrue(waitFor(timeout: 10) { daysAnswered() >= 7 }, "the day did not come back")
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/usage" } }, "Settings did not ask for its AI estimates")
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(lunch.waitForExistence(timeout: 5), "the Today tab did not come back")
        pause(1)
        XCTAssertFalse(app.navigationBars["Edit meal"].exists, "the meal tapped before opened while Settings was shown")
        XCTAssertFalse(app.textFields["meal-title"].exists, "the meal tapped before opened while Settings was shown")
    }

    /// The line about a calculated goal, a state a day: none while the day loads; a weight asked for; at the
    /// pace, over the goal-weight line, under it, at the goal weight, holding, and held at the minimum.
    @MainActor
    func testTheCalculatedGoalIsExplained() throws {
        let plans = "today-plan-answers"
        let server = try startServer(plans)
        let states: [(answer: String, line: String)] = [
            ("needs-weight", "Log a weight to get your calculated goal. Until then this is your fixed goal."),
            ("on-pace", "You burn about 2,291 a day at 178.2 lb; 446 under that loses 0.5% a week."),
            ("over-the-line", "You burn about 2,296 a day at 178.9 lb; 447 under that loses 0.5% a week. You are 1.2 lb over your goal weight for today, so 224 more is cut to catch up."),
            ("under-the-line", "You burn about 2,281 a day at 176.8 lb; 442 under that loses 0.5% a week. You are 0.9 lb under your goal weight for today, so 221 is added back."),
            ("at-goal-weight", "You burn about 2,090 a day at 149.6 lb. You are at your goal weight, so the goal is to hold it."),
            ("holding", "You burn about 2,283 a day at 177 lb. The goal is to hold your weight."),
            ("at-the-minimum", "You burn about 1,412 a day at 131 lb; 328 under that loses 0.5% a week. You are 2.4 lb over your goal weight for today, so 164 more is cut to catch up. The goal is held at the 1,200 minimum."),
        ]
        let first = StubHold()
        for (back, state) in states.enumerated() {
            let answer = try StubAnswer.fixture("day-\(state.answer).json", scenario: plans)
            server.answer("GET", "/api/days/\(Self.day(-back))", back == 0 ? answer.held(by: first) : answer)
        }
        let app = launchApp(server, token: token)
        let line = app.staticTexts["plan-line"]

        XCTAssertTrue(app.staticTexts["Loading…"].waitForExistence(timeout: 30), "Today did not start to load")
        XCTAssertFalse(line.exists, "a line about the goal before the day came")
        first.release()

        for (back, state) in states.enumerated() {
            if back > 0 { app.buttons["Previous day"].tap() }
            let said = waitFor { line.exists && line.label == state.line }
            snap("today-plan-\(state.answer)")
            XCTAssertTrue(said, "\(state.answer): \(line.exists ? line.label : "no line")")
        }

        // Under what is left of the goal, and over the macros, as on the page.
        XCTAssertGreaterThanOrEqual(line.frame.minY, app.staticTexts["1,200 left of 1,200"].frame.maxY)
        let macros = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Protein")).firstMatch
        XCTAssertLessThanOrEqual(line.frame.maxY, macros.frame.minY)
        XCTAssertEqual(sent(server), ["GET /api/me 200"] + states.indices.map { "GET /api/days/\(Self.day(-$0)) 200" })
    }

    /// The message to someone given a seat in the free AI program: an OK that fails says why and leaves it, on
    /// any day and at the next launch, as the server still has it; an OK that is answered takes it away.
    @MainActor
    func testTheMessageAboutAIUsesStaysUntilItIsClosed() throws {
        let server = try startServer(answers, "settings-answers")
        let today = Self.day(0)
        let yesterday = Self.day(-1)
        let answered = StubHold()
        server.answer("GET", "/api/me", try .fixture("me-notice.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: answers))
        server.answer("GET", "/api/days/\(yesterday)", try .fixture("day-empty.json", scenario: answers))
        server.answer(
            "POST", "/api/me/ai-notice",
            .json(#"{"error":"Something went wrong on the server."}"#, status: 500),
            try .fixture("me-notice-closed.json", scenario: answers).held(by: answered)
        )
        var app = launchApp(server, token: token)
        var message = app.staticTexts["ai-notice"]
        let shown = message.waitForExistence(timeout: 30)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10), "Today did not load")
        snap("today-ai-notice")
        XCTAssertTrue(shown, "the message was not shown")
        XCTAssertEqual(message.label, "Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you 10 AI uses a day, free. You keep it for as long as you save a meal or a weight at least once every 30 days. After 30 days with neither, the seat ends and you have 3 free AI uses a month. You keep everything you have logged. Settings shows the date.")
        XCTAssertLessThanOrEqual(app.buttons["OK"].frame.maxY, app.buttons["Log a food"].frame.minY, "not over Log a food, as on the page")

        // Refused: why is said, the message stays, and the day is not offered to be loaded again.
        app.buttons["OK"].tap()
        let why = app.staticTexts["Something went wrong on the server."]
        let failed = why.waitForExistence(timeout: 10)
        snap("today-ai-notice-failed")
        XCTAssertTrue(failed, "the failure was not said")
        XCTAssertTrue(message.exists, "the message went though closing it failed")
        XCTAssertTrue(app.buttons["OK"].isEnabled, "OK cannot be pressed again")
        XCTAssertFalse(app.buttons["Try again"].exists)

        // Another day: the message, and no more of the failure.
        app.buttons["Previous day"].tap()
        XCTAssertTrue(app.staticTexts["Yesterday"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10))
        XCTAssertTrue(message.exists, "the message is not on another day")
        XCTAssertFalse(why.exists, "the failure is still said on another day")

        // The app closed and opened again: the server still has the message, so it is shown again.
        app.terminate()
        app = launchApp(server, token: token)
        message = app.staticTexts["ai-notice"]
        XCTAssertTrue(message.waitForExistence(timeout: 30), "the message was not shown at the next launch")
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10), "Today did not load")
        app.buttons["OK"].tap()
        XCTAssertTrue(waitFor { server.requests("POST", "/api/me/ai-notice").count == 2 }, "OK sent nothing")
        XCTAssertTrue(message.exists, "the message went before the server answered")
        XCTAssertFalse(app.buttons["OK"].isEnabled, "OK can be pressed twice")
        answered.release()
        let gone = message.waitForNonExistence(timeout: 10)
        snap("today-ai-notice-closed")
        XCTAssertTrue(gone, "the message stayed after it was closed")
        XCTAssertFalse(app.buttons["OK"].exists)

        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(server.waitForRequest("GET", "/api/usage") != nil, "Settings did not open")
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.buttons["Log a food"].waitForExistence(timeout: 10))
        XCTAssertFalse(message.exists, "the message came back")

        let posts = server.requests("POST", "/api/me/ai-notice")
        XCTAssertTrue(posts.allSatisfy { $0.body.isEmpty && $0.header("Authorization") == "Bearer \(token)" })
        XCTAssertEqual(Array(sent(server).prefix(7)), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/me/ai-notice 500", "GET /api/days/\(yesterday) 200",
            "GET /api/me 200", "GET /api/days/\(today) 200", "POST /api/me/ai-notice 200",
        ])
    }

    // MARK: Helpers

    /// Scrolls the editor until `element` is clear of the totals pinned at the foot. A tap on a part of
    /// the page under them lands on them, though the tests' own check would call it hittable.
    @MainActor
    private func scrollAboveTheTotals(_ element: XCUIElement, _ app: XCUIApplication) {
        let totals = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", " kcal · P ")).firstMatch
        XCTAssertTrue(totals.waitForExistence(timeout: 5), "the editor shows no totals")
        for _ in 0..<5 {
            if element.frame.maxY <= totals.frame.minY - 40 { break }
            app.swipeUp()
        }
        XCTAssertLessThan(element.frame.maxY, totals.frame.minY - 40, "\(element) is still under the totals")
    }

    /// The phone's date `offset` days from today, "YYYY-MM-DD", as the app's `Days.localDay` writes it.
    static func day(_ offset: Int) -> String {
        let calendar = Calendar(identifier: .gregorian)
        let date = calendar.date(byAdding: .day, value: offset, to: Date())!
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }
}
