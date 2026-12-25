import XCTest

/// The Weight screen (WeightView, and the editor behind the road's Edit in WeightEditorView), on the real
/// server's answers kept in Fixtures/weight-answers, reached from Today's empty day (Fixtures/today-answers)
/// by its tab (docs/ios.md, "Weight").
///
/// The app asks for the weigh-ins with the phone's own date and saves to it, so each test answers the
/// paths in code. The answers inside were printed on 2026-12-09 and keep their days; the tests find a
/// weigh-in by its day in its buttons' labels, which do not depend on the date the tests run. What does
/// (today, the day picked, the word a day is written as) is worked out from that date by the app's rules.
final class WeightTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "weight-answers"

    /// A failed load says why in the top row and offers Try again; then no weigh-ins; the day opens a
    /// calendar, and a tap outside it closes it with the day kept.
    @MainActor
    func testNoWeighInsLogged() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            .json(#"{"error":"The server is busy. Try again in a few seconds."}"#, status: 503),
            try .fixture("weights-none.json", scenario: answers)
        )
        let app = try openWeight(server)

        let offered = app.buttons["Try again"].waitForExistence(timeout: 10)
        snap("weight-load-failed")
        XCTAssertTrue(offered, "a failed load offered no Try again")
        XCTAssertTrue(app.staticTexts["The server is busy. Try again in a few seconds."].exists)

        app.buttons["Try again"].tap()
        let empty = app.staticTexts["No weights logged yet."].waitForExistence(timeout: 10)
        snap("weight-none")
        XCTAssertTrue(empty, "no weigh-ins were not said")
        XCTAssertFalse(app.staticTexts["The server is busy. Try again in a few seconds."].exists, "the failure stayed")
        XCTAssertTrue(app.staticTexts["Weight"].exists)
        let day = app.buttons["weigh-in-day"]
        XCTAssertEqual(day.label, "Day of this weigh-in")
        XCTAssertEqual(day.value as? String, "Today")
        let weight = app.textFields["weigh-in-weight"]
        XCTAssertTrue(weight.exists)
        XCTAssertEqual(weight.label, "Weight in pounds")
        XCTAssertTrue(app.buttons["Save"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["weight-chart"].exists, "a chart with no weigh-ins")
        // No lead card, and the road says why it is empty.
        XCTAssertFalse(app.staticTexts["road-big"].exists, "a lead card with no weigh-ins")
        XCTAssertTrue(app.staticTexts["What comes next"].exists)
        XCTAssertTrue(app.staticTexts["Log your weight above, and your milestones show here."].exists)
        XCTAssertTrue(app.buttons["road-edit"].exists, "the road has no Edit with nothing logged")
        XCTAssertFalse(app.staticTexts[Self.editNote].exists, "a note under a road that is not there")
        XCTAssertFalse(app.buttons["weigh-in-log"].exists, "a log with no weigh-ins")

        // The weigh-ins are asked for with the phone's date.
        let asked = try XCTUnwrap(server.requests("GET", "/api/weights").last)
        XCTAssertEqual(asked.target, "/api/weights?today=\(today)")
        XCTAssertEqual(asked.header("Authorization"), "Bearer \(token)")

        day.tap()
        let calendar = app.datePickers.firstMatch.waitForExistence(timeout: 5)
        snap("weight-day-picker", after: 1)
        XCTAssertTrue(calendar, "the day opened no calendar")
        // Below the calendar, which hangs from the day at the top, and above the tab bar.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForNonExistence(timeout: 5), "a tap outside did not close the calendar")
        XCTAssertEqual(day.value as? String, "Today")

        // Save with nothing typed sends nothing.
        app.buttons["Save"].tap()
        pause(1)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200",
            "GET /api/weights?today=\(today) 503", "GET /api/weights?today=\(today) 200",
        ])
    }

    /// Twelve weigh-ins on a plan: under the lead card and the road, the chart with its three lines, its
    /// low and high and its legend, and the log closed.
    @MainActor
    func testSeveralWithTheChart() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/weights", try .fixture("weights-several.json", scenario: answers))
        let app = try openWeight(server)

        let chart = app.descendants(matching: .any)["weight-chart"]
        let shown = chart.waitForExistence(timeout: 10)
        XCTAssertEqual(app.staticTexts["road-big"].label, "15.5 lb to go")
        // The chart is under the lead card and the road.
        if shown { reach(chart, app) }
        snap("weight-several", after: 1)
        XCTAssertTrue(shown, "no chart")
        XCTAssertEqual(chart.label, "Weight from 184.8 to 188.4 pounds over 12 entries")
        for text in ["Low 184.8 lb", "High 188.4 lb", "Each weigh-in", "7-day average", "Goal"] {
            XCTAssertTrue(app.staticTexts[text].exists, text)
        }
        let log = app.buttons["weigh-in-log"]
        XCTAssertTrue(log.exists)
        XCTAssertEqual(log.label, "All 12 weigh-ins")
        XCTAssertFalse(app.buttons["Delete weight for 2026-12-08"].exists, "the log is open")
        XCTAssertFalse(app.staticTexts["No weights logged yet."].exists)

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200"])
    }

    /// The log opened: each weigh-in with its average, Change and Delete. Change puts its day and weight in
    /// the top row. Delete asks first: cancelled, nothing is sent; confirmed, the weigh-in is deleted and the
    /// log, still open, loads again without it.
    @MainActor
    func testTheLogOpen() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            try .fixture("weights-after-save.json", scenario: answers),
            try .fixture("weights-after-delete.json", scenario: answers)
        )
        server.answer("DELETE", "/api/weights/2026-12-08", try .fixture("weigh-in-deleted.json", scenario: answers))
        let app = try openWeight(server)

        let log = app.buttons["weigh-in-log"]
        XCTAssertTrue(log.waitForExistence(timeout: 10), "no weigh-in log")
        XCTAssertEqual(log.label, "All 13 weigh-ins")
        reach(log, app)
        log.tap()
        let change = app.buttons["Change the weight for 2026-12-08"]
        let opened = change.waitForExistence(timeout: 5)
        reach(change, app)
        snap("weight-log-open")
        XCTAssertTrue(opened, "the log did not open")
        XCTAssertTrue(app.staticTexts["185.3 lb"].exists)
        XCTAssertTrue(app.staticTexts["avg 185.6"].exists)
        XCTAssertTrue(app.buttons["Delete weight for 2026-12-08"].exists)
        XCTAssertTrue(app.buttons["Change the weight for 2026-11-25"].exists, "the oldest weigh-in is not in the log")

        change.tap()
        let weight = app.textFields["weigh-in-weight"]
        XCTAssertTrue(waitFor(timeout: 5) { weight.value as? String == "185.3" }, "Change did not put the weight in the row")
        XCTAssertTrue(weight.isHittable, "the row did not come into view")
        snap("weight-change", after: 1)
        let day = app.buttons["weigh-in-day"]
        XCTAssertNotEqual(day.value as? String, "Today", "Change did not put the day in the row")
        // The keyboard, if Change brings it, comes up after the row has its weight.
        let done = app.toolbars.buttons["Done"]
        if done.waitForExistence(timeout: 3) { done.tap() }

        let delete = app.buttons["Delete weight for 2026-12-08"]
        reach(delete, app)
        delete.tap()
        // Nothing is sent until the question is answered. The question's Delete is the only button
        // labelled just "Delete": each entry's says which day it deletes.
        let confirm = app.buttons["Delete"]
        let asked = confirm.waitForExistence(timeout: 5)
        pause(1) // for the question to finish coming up
        snap("weight-delete-confirm")
        XCTAssertTrue(asked, "Delete did not ask first")
        // It names the weigh-in as its entry does: 2026-12-08 is "Yesterday" on 2026-12-09, its date later.
        let entry = try Self.entryWord("2026-12-08", today: today)
        let question = "Delete the weigh-in for \(entry), 185.3 lb?"
        XCTAssertTrue(app.staticTexts[question].exists, "the question is not \"\(question)\"")
        XCTAssertTrue(app.staticTexts["It cannot be undone."].exists)
        XCTAssertTrue(server.requests("DELETE", "/api/weights/2026-12-08").isEmpty, "deleted before the question was answered")
        // iOS 26 shows the question as a popover with no Cancel: a tap outside it, in the page's left
        // margin where nothing else answers a tap, cancels.
        if app.buttons["Cancel"].exists {
            app.buttons["Cancel"].tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3)).tap()
        }
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 5), "the question did not close")
        pause(1)
        XCTAssertTrue(server.requests("DELETE", "/api/weights/2026-12-08").isEmpty, "Cancel deleted the weigh-in")
        XCTAssertTrue(delete.exists, "Cancel took the weigh-in out of the log")

        reach(delete, app)
        delete.tap()
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Delete did not ask the second time")
        confirm.tap()
        XCTAssertTrue(delete.waitForNonExistence(timeout: 10), "the deleted weigh-in is still in the log")
        XCTAssertEqual(log.label, "All 12 weigh-ins")
        XCTAssertTrue(app.buttons["Delete weight for 2026-12-07"].exists, "the log closed")
        snap("weight-deleted")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "DELETE /api/weights/2026-12-08 200", "GET /api/weights?today=\(today) 200",
        ])
    }

    /// Save with nothing typed while the log is still on its way: it says what is missing, and the log
    /// goes on loading, with no "Try again".
    @MainActor
    func testAnEmptyWeightWhileTheLogLoads() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        let log = StubHold()
        server.answer("GET", "/api/weights", try .fixture("weights-several.json", scenario: answers).held(by: log))
        let app = try openWeight(server)

        XCTAssertTrue(app.staticTexts["Loading…"].waitForExistence(timeout: 10), "the log is not loading")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Type your weight."].waitForExistence(timeout: 10), "an empty weight was not said")
        XCTAssertTrue(app.staticTexts["Loading…"].exists, "Loading… gave way")
        XCTAssertFalse(app.buttons["Try again"].exists, "Try again shows while the log loads")
        log.release()
        XCTAssertTrue(app.buttons["weigh-in-log"].waitForExistence(timeout: 10), "the weigh-ins did not load")
    }

    /// A weight typed and saved: "Saving…" while it is out, then the row empty again and the log with it.
    @MainActor
    func testLoggingAWeighIn() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            try .fixture("weights-several.json", scenario: answers),
            try .fixture("weights-after-save.json", scenario: answers)
        )
        server.answer("PUT", "/api/weights/\(today)", try .fixture("weigh-in-saved.json", scenario: answers).delayed(by: 4))
        let app = try openWeight(server)

        let weight = app.textFields["weigh-in-weight"]
        XCTAssertTrue(app.buttons["weigh-in-log"].waitForExistence(timeout: 10), "the weigh-ins did not load")

        // Nothing typed: nothing sent (the requests are checked at the end), and it is said.
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Type your weight."].waitForExistence(timeout: 10), "an empty weight was not said")
        snap("weight-empty", after: 1)
        XCTAssertTrue(waitForFocus(weight), "the cursor did not go to the weight")

        weight.tap()
        weight.typeText("181.6")
        let typed = waitFor { weight.value as? String == "181.6" }
        snap("weight-typing")
        XCTAssertTrue(typed, "the weight holds \(String(describing: weight.value))")
        XCTAssertFalse(app.staticTexts["Type your weight."].exists, "it is still said of a weight that is typed")

        app.buttons["Save"].tap()
        let saving = app.staticTexts["Saving…"].waitForExistence(timeout: 5)
        snap("weight-saving")
        XCTAssertTrue(saving, "no Saving… while the weigh-in was out")
        let put = server.waitForRequest("PUT", "/api/weights/\(today)")
        XCTAssertNotNil(put, "no weigh-in was sent")
        let sentBody = body(put)
        XCTAssertEqual(Array(sentBody.keys), ["weight_lb"], put?.bodyText ?? "")
        XCTAssertEqual(sentBody["weight_lb"] as? Double, 181.6)

        let log = app.buttons["weigh-in-log"]
        XCTAssertTrue(waitFor(timeout: 15) { log.exists && log.label == "All 13 weigh-ins" }, "the log did not load again")
        XCTAssertFalse(app.staticTexts["Saving…"].exists)
        XCTAssertNotEqual(weight.value as? String, "181.6", "the row kept the weight saved")
        XCTAssertEqual(app.buttons["weigh-in-day"].value as? String, "Today")
        snap("weight-saved")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/weights/\(today) 200", "GET /api/weights?today=\(today) 200",
        ])
    }

    /// A past day picked in the calendar, with the app in Pacific/Kiritimati (UTC+14, set by `TZ`), so a day
    /// worked out in UTC instead of the phone's zone would be a day out: the calendar steps back a month
    /// and the 15th is picked; the row names it by the app's rule, and Save sends the weigh-in to that day,
    /// then starts the row again on today. The 15th of last month is never today or yesterday, and is in
    /// another year only in January, which the expected word follows, so no day of the year is special.
    @MainActor
    func testSavingToAPickedDay() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Pacific/Kiritimati"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let now = Date()
        let today = Self.day(now, calendar)
        let monthBefore = try XCTUnwrap(calendar.date(byAdding: .month, value: -1, to: now))
        let lastMonth = calendar.dateComponents([.year, .month], from: monthBefore)
        let picked = try XCTUnwrap(calendar.date(from: DateComponents(year: lastMonth.year, month: lastMonth.month, day: 15)))
        let pickedDay = Self.day(picked, calendar)
        // `WeighInRow.dayWord`: not today or yesterday, so the date, with its year when that is not today's.
        let word = Self.written(picked, in: zone, withYear: lastMonth.year != calendar.component(.year, from: now))

        let server = try startServer(answers, "today-signed-in")
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            try .fixture("weights-several.json", scenario: answers),
            try .fixture("weights-after-save.json", scenario: answers)
        )
        server.answer("PUT", "/api/weights/\(pickedDay)", try .fixture("weigh-in-saved.json", scenario: answers))
        let app = try openWeight(server, environment: ["TZ": zone.identifier])
        XCTAssertTrue(app.buttons["weigh-in-log"].waitForExistence(timeout: 10), "the weigh-ins did not load")

        let day = app.buttons["weigh-in-day"]
        day.tap()
        let picker = app.datePickers.firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "the day opened no calendar")
        // The calendar opens on today's month. Its buttons' labels are read only when one is missing.
        let previous = picker.buttons["Previous Month"]
        if !previous.waitForExistence(timeout: 5) {
            XCTFail("no Previous Month button in the calendar: \(picker.buttons.allElementsBoundByIndex.map(\.label))")
        }
        previous.tap()
        let cell = dayCell(picked, in: picker, zone: zone)
        if !cell.waitForExistence(timeout: 5) {
            XCTFail("no button for \(pickedDay) in the calendar: \(picker.buttons.allElementsBoundByIndex.map(\.label))")
        }
        cell.tap()
        XCTAssertTrue(picker.waitForNonExistence(timeout: 5), "picking a day did not close the calendar")
        snap("weight-picked-day", after: 1)
        XCTAssertEqual(day.value as? String, word, "the row does not name the day picked")

        let weight = app.textFields["weigh-in-weight"]
        weight.tap()
        typeAndWait("181.6", into: weight)
        app.buttons["Save"].tap()
        let put = server.waitForRequest("PUT", "/api/weights/\(pickedDay)")
        XCTAssertNotNil(put, "the weigh-in was not sent to \(pickedDay): \(server.requests.map(\.target))")
        XCTAssertEqual(body(put)["weight_lb"] as? Double, 181.6)
        let log = app.buttons["weigh-in-log"]
        XCTAssertTrue(waitFor(timeout: 15) { log.exists && log.label == "All 13 weigh-ins" }, "the log did not load again")
        XCTAssertEqual(day.value as? String, "Today", "after a save the row did not start again on today")

        // `today` is Kiritimati's date, so these paths also show the app took the zone, whenever that date
        // is not UTC's (from 10:00 to midnight UTC).
        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/weights/\(pickedDay) 200", "GET /api/weights?today=\(today) 200",
        ])
    }

    /// Refusals: a weight below the field's minimum is refused on the phone in Safari's words and sends
    /// nothing; a weigh-in the server refuses (the log full) is said in its words, the weight kept.
    @MainActor
    func testARefusal() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/weights", try .fixture("weights-several.json", scenario: answers))
        server.answer("PUT", "/api/weights/\(today)", try .fixture("weight-log-full.json", scenario: answers))
        let app = try openWeight(server)

        let weight = app.textFields["weigh-in-weight"]
        XCTAssertTrue(app.buttons["weigh-in-log"].waitForExistence(timeout: 10), "the weigh-ins did not load")
        weight.tap()
        typeAndWait("15", into: weight)
        app.buttons["Save"].tap()
        let tooSmall = app.staticTexts["Value must be greater than or equal to 20"].waitForExistence(timeout: 5)
        snap("weight-too-small")
        XCTAssertTrue(tooSmall, "a weight under 20 was not refused")
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/weights/\(today)").isEmpty, "a weight under 20 was sent")

        weight.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        weight.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 2) + "181.6")
        XCTAssertTrue(waitFor { weight.value as? String == "181.6" }, "the weight holds \(String(describing: weight.value))")
        app.buttons["Save"].tap()
        let words = "Your weight log holds 10,000 weigh-ins, the most it can. Delete an old one to add a day."
        let said = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch.waitForExistence(timeout: 10)
        snap("weight-log-full")
        XCTAssertTrue(said, "the server's refusal was not said")
        XCTAssertFalse(app.staticTexts["Value must be greater than or equal to 20"].exists, "the earlier refusal stayed")
        XCTAssertEqual(weight.value as? String, "181.6", "the refused weight was not kept")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/weights/\(today) 429",
        ])
    }

    /// A plan with sizes and special dates (`weights-road-long.json`): the lead card with what is left, the
    /// bar and the sentence about the average; the road with the rows passed folded into one line, now, the
    /// first four ahead and the goal weight. "Show all" shows the six more, and the fold opens what is passed.
    /// The answer keeps the days it was printed with, so each day's words are worked out from the date of
    /// the run by the app's rules (`RoadCard.words`).
    @MainActor
    func testTheRoadToTheGoal() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/weights", try .fixture("weights-road-long.json", scenario: answers))
        let app = try openWeight(server)

        let big = app.staticTexts["road-big"]
        let shown = big.waitForExistence(timeout: 10)
        snap("weight-road", after: 1)
        XCTAssertTrue(shown, "no lead card")
        XCTAssertEqual(big.label, "33.8 lb to go")
        XCTAssertEqual(
            app.descendants(matching: .any)["road-bar"].label,
            "From 268 lb at the start to your goal of 214 lb. Your 7-day average is 247.8 lb, and the next milestone is 247.5 lb."
        )
        XCTAssertTrue(app.staticTexts["Your 7-day average is 247.8 lb, 15.2 lb above today's goal of 232.6 lb."].exists)
        XCTAssertFalse(app.descendants(matching: .any)["road-set-goal-weight"].exists, "a goal weight is offered to one who has one")

        XCTAssertTrue(app.staticTexts["What comes next"].exists)
        let passed = app.buttons["road-passed"]
        XCTAssertEqual(passed.label, "✓ 3 milestones reached, 1 date passed")
        XCTAssertFalse(app.staticTexts["Start"].exists, "the rows passed are shown before their fold is opened")
        XCTAssertTrue(app.staticTexts["Now"].exists)
        XCTAssertTrue(app.staticTexts["Today, your 7-day average"].exists)
        XCTAssertTrue(app.staticTexts["Next Pants size 44"].exists, "the next row does not say Next")
        XCTAssertTrue(app.staticTexts["247.5 lb"].exists)
        XCTAssertTrue(app.staticTexts["240 lb"].exists)
        // The goal line passed 240 lb on 2026-11-18, before the answer was printed: "Was due".
        let due = try Self.ahead("2026-11-18", today: today)
        XCTAssertTrue(app.staticTexts[due].exists, "the 240 lb row does not say \"\(due)\"")
        XCTAssertTrue(app.staticTexts["Weigh-in with Sam"].exists)
        XCTAssertTrue(app.staticTexts["Goal weight"].exists)
        XCTAssertTrue(app.staticTexts["214 lb"].exists)
        let goalDay = try Self.ahead("2027-02-06", today: today)
        XCTAssertTrue(app.staticTexts[goalDay].exists, "the goal weight's row does not say \"\(goalDay)\"")
        XCTAssertFalse(app.staticTexts["Shirt size L"].exists, "more than four rows ahead are shown")

        let showAll = app.buttons["road-show-all"]
        XCTAssertEqual(showAll.label, "Show all (6 more)")
        reach(showAll, app)
        showAll.tap()
        XCTAssertTrue(app.staticTexts["Shirt size L"].waitForExistence(timeout: 5), "Show all showed no more")
        XCTAssertEqual(showAll.label, "Show fewer")
        reach(showAll, app)
        snap("weight-road-all")
        for text in ["230.8 lb", "230 lb", "Christmas", "227.4 lb", "Pants size 40", "220 lb", "Birthday"] {
            XCTAssertTrue(app.staticTexts[text].exists, text)
        }
        // A date says its day, or "Today", and that it comes every year; it is never "due".
        let christmas = try Self.dateWord("2026-12-25", today: today) + ", every year"
        XCTAssertTrue(app.staticTexts[christmas].exists, "Christmas does not say \"\(christmas)\"")
        let note = "Sizes are an estimate. They assume your waist shrinks in step with your weight, and each shirt size is an equal step in weight, counting up from XXS, and that you follow your goal line."
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", note)).firstMatch.exists, "the sizes' note is not said")
        XCTAssertFalse(app.staticTexts[Self.editNote].exists, "Edit is pointed at with dates and sizes added")

        reach(passed, app)
        passed.tap()
        XCTAssertTrue(app.staticTexts["Start"].waitForExistence(timeout: 5), "the fold did not open")
        reach(app.staticTexts["Start"], app)
        snap("weight-road-passed")
        for text in ["268 lb", "260 lb", "Old trip", "Pants size 46", "258.8 lb", "250 lb"] {
            XCTAssertTrue(app.staticTexts[text].exists, text)
        }
        let started = try "Started " + Self.roadWord("2026-09-01", today: today)
        XCTAssertTrue(app.staticTexts[started].exists, "the start does not say \"\(started)\"")
        let reached = try "Reached " + Self.roadWord("2026-10-01", today: today)
        XCTAssertTrue(app.staticTexts[reached].exists, "the 260 lb row does not say \"\(reached)\"")

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200"])
    }

    /// The lead card's other faces, each on the server's answer for it, the Weight tab selected again for
    /// each: no goal weight (the average leads, how far it has come, and where a goal weight is set); a goal
    /// weight above the start; the goal weight reached; and a goal weight with a pace of zero, where the
    /// road has no days.
    @MainActor
    func testTheLeadCardsOtherFaces() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/weights", try .fixture("weights-road-no-goal.json", scenario: answers))
        let app = try openWeight(server)
        let big = app.staticTexts["road-big"]
        let bar = app.descendants(matching: .any)["road-bar"]
        let setGoal = app.descendants(matching: .any)["road-set-goal-weight"]

        // A plan with no goal weight.
        let noGoal = waitFor { big.exists && big.label == "198.2 lb" }
        snap("weight-road-no-goal", after: 1)
        XCTAssertTrue(noGoal, "the average does not lead with no goal weight")
        XCTAssertTrue(app.staticTexts["Your 7-day average"].exists)
        XCTAssertTrue(app.staticTexts["Down 2.8 lb from 201 lb in 38 days."].exists)
        XCTAssertTrue(setGoal.exists, "nothing says where a goal weight is set")
        // A button into Settings, for every account (GoalTests.testSetAGoalWeightOpensSettingsAtIt).
        XCTAssertEqual(setGoal.label, "Set a goal weight")
        XCTAssertTrue(app.buttons["road-set-goal-weight"].exists, "Set a goal weight is not a button")
        XCTAssertFalse(bar.exists, "a bar with no goal weight")
        XCTAssertEqual(app.buttons["road-passed"].label, "✓ Where you started")
        XCTAssertTrue(app.staticTexts["Next Pants size 36"].exists)
        XCTAssertTrue(app.staticTexts["Set a goal weight to see when you should reach each one."].exists)
        XCTAssertTrue(app.staticTexts["Sizes are an estimate. They assume your waist shrinks in step with your weight."].exists)
        XCTAssertFalse(app.buttons["road-show-all"].exists, "Show all with four rows ahead")

        // A goal weight above the weight the plan started at.
        try selectWeightAgain(app, server, "weights-road-gaining.json")
        let gaining = waitFor { big.exists && big.label == "142.5 lb" }
        snap("weight-road-gaining", after: 1)
        XCTAssertTrue(gaining, "the average does not lead while gaining")
        XCTAssertTrue(app.staticTexts["Your goal weight is 150 lb, 7.5 lb above your average."].exists)
        XCTAssertTrue(app.staticTexts["Up 2.5 lb from 140 lb in 38 days."].exists)
        XCTAssertFalse(setGoal.exists, "a goal weight is offered to one who has one")
        XCTAssertFalse(bar.exists, "a bar while gaining")
        XCTAssertTrue(app.staticTexts["Next Goal weight"].exists)

        // The goal weight reached.
        try selectWeightAgain(app, server, "weights-road-reached.json")
        let reached = app.staticTexts["Goal reached"].waitForExistence(timeout: 10)
        snap("weight-road-reached", after: 1)
        XCTAssertTrue(reached, "Goal reached is not said")
        XCTAssertFalse(big.exists, "a number leads once the goal is reached")
        XCTAssertEqual(bar.label, "From 176 lb at the start to your goal of 170 lb. Your 7-day average is 169.6 lb.")
        XCTAssertTrue(app.staticTexts["Your 7-day average is 169.6 lb, 1.7 lb under today's goal of 171.3 lb."].exists)
        let reachedOn = try "Reached " + Self.roadWord("2026-12-08", today: today)
        XCTAssertTrue(app.staticTexts[reachedOn].exists, "the goal weight's row does not say \"\(reachedOn)\"")

        // A goal weight and a pace of zero: weights with no days.
        try selectWeightAgain(app, server, "weights-road-no-pace.json")
        let noPace = waitFor { big.exists && big.label == "18.2 lb to go" }
        snap("weight-road-no-pace", after: 1)
        XCTAssertTrue(noPace, "what is left does not lead")
        XCTAssertEqual(app.buttons["road-passed"].label, "✓ 1 milestone reached")
        XCTAssertTrue(app.staticTexts["Next 190 lb"].exists)
        XCTAssertTrue(app.staticTexts["Choose a weekly pace above zero in Settings to see dates."].exists)

        // A road this version cannot read, here one in a state a later server could add: no lead card, the
        // road's card says why, and the rest of the screen is as ever.
        try selectWeightAgain(app, server, answer: laterRoad("weights-several.json"))
        let unreadable = app.staticTexts["This version of the app cannot show your road. Update the app to see it."]
        let toldWhy = unreadable.waitForExistence(timeout: 10)
        snap("weight-road-unreadable", after: 1)
        XCTAssertTrue(toldWhy, "a road this version cannot read is not said")
        XCTAssertFalse(big.exists, "a lead card with no road")
        XCTAssertTrue(app.buttons["road-edit"].exists, "no Edit beside a road this version cannot read")
        XCTAssertEqual(app.buttons["weigh-in-log"].label, "All 12 weigh-ins")

        // One request for each selection of the tab: selecting it again once asked twice.
        XCTAssertEqual(server.requests("GET", "/api/weights").count, 5)
    }

    /// The road's Edit, then the special dates: "Add a date" offers the next holidays, which only fill the
    /// form; Save with nothing typed sends nothing; a holiday saved, then a trip typed with its day picked
    /// in the calendar; Change with a blank name refused by the server in its words, then saved; Change of
    /// a date removed meanwhile (404) closes the form and says so over the editor; Remove sends at once;
    /// Done shows the road again.
    @MainActor
    func testSpecialDates() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let now = Date()
        let today = Self.day(now, calendar)
        // A day of this month that is not today: today is the calendar's day before one is picked, and a
        // tap on the day already chosen changes nothing.
        let month = calendar.dateComponents([.year, .month, .day], from: now)
        let picked = try XCTUnwrap(calendar.date(from: DateComponents(year: month.year, month: month.month, day: month.day == 15 ? 16 : 15)))
        let pickedDay = Self.day(picked, calendar)

        let server = try startServer(answers, "today-signed-in")
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            try .fixture("weights-several.json", scenario: answers),
            try .fixture("weights-one-date.json", scenario: answers),
            try .fixture("weights-dates.json", scenario: answers),
            try .fixture("weights-date-changed.json", scenario: answers),
            try .fixture("weights-one-date.json", scenario: answers),
            try .fixture("weights-several.json", scenario: answers)
        )
        server.answer(
            "POST", "/api/special-dates",
            try .fixture("special-date-added.json", scenario: answers),
            try .fixture("special-date-added-trip.json", scenario: answers)
        )
        server.answer(
            "PUT", "/api/special-dates/2",
            try .fixture("special-date-blank.json", scenario: answers),
            try .fixture("special-date-changed.json", scenario: answers),
            try .fixture("special-date-gone.json", scenario: answers)
        )
        server.answer("DELETE", "/api/special-dates/1", try .fixture("special-date-removed.json", scenario: answers))
        let app = try openWeight(server)

        // Nothing added yet: the road's last note points at Edit.
        let edit = app.buttons["road-edit"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the road has no Edit")
        XCTAssertEqual(edit.label, "Edit your special dates and sizes")
        XCTAssertTrue(app.staticTexts[Self.editNote].exists, "the road does not point at Edit")
        reach(edit, app)
        edit.tap()
        let done = app.buttons["road-edit-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5), "Edit opened no editor")
        XCTAssertFalse(app.staticTexts["What comes next"].exists, "the road stayed beside the editor")
        for text in ["Your dates and sizes", "Special dates", Self.noDates, "Sizes",
                     "Give a waist size to see roughly when each smaller pants size should fit.",
                     "Give a shirt size to see roughly when each smaller shirt size should fit."] {
            XCTAssertTrue(app.staticTexts[text].exists, text)
        }
        XCTAssertTrue(app.buttons["Add your waist size"].exists)
        XCTAssertTrue(app.buttons["Add your shirt size"].exists)
        reachBelowTheClock(done, app)
        snap("weight-editor")

        // A holiday picked and saved.
        let add = app.buttons["Add a date"]
        reach(add, app)
        add.tap()
        let holiday = app.buttons["holiday-0"]
        XCTAssertTrue(holiday.waitForExistence(timeout: 5), "Add a date offered no holidays")
        XCTAssertTrue(app.staticTexts["Pick a holiday, or type your own below."].exists)
        let name = app.textFields["date-name"]
        let day = app.buttons["date-day"]
        XCTAssertEqual(day.value as? String, "Choose a day")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "date-yearly").firstMatch.value as? String, "Not ticked")
        let save = app.buttons["Save date"]
        reach(save, app)
        snap("weight-date-form")
        save.tap()
        pause(1)
        XCTAssertTrue(server.requests("POST", "/api/special-dates").isEmpty, "a date with no name was sent")
        XCTAssertTrue(app.staticTexts["Type a name."].waitForExistence(timeout: 5), "a date with no name was not said")
        snap("weight-date-empty", after: 1)
        dismissKeyboard(app)
        reach(holiday, app)
        holiday.tap()
        // An empty field's value is its placeholder.
        let holidayName = try XCTUnwrap(name.value as? String)
        XCTAssertNotEqual(holidayName, "e.g. Beach trip", "the holiday did not fill the name")
        XCTAssertNotEqual(day.value as? String, "Choose a day", "the holiday did not fill the day")
        reach(save, app)
        save.tap()
        let christmas = app.staticTexts["Christmas Day"]
        XCTAssertTrue(christmas.waitForExistence(timeout: 10), "the date saved is not listed")
        let holidaySent = body(server.requests("POST", "/api/special-dates").first)
        XCTAssertEqual(holidaySent["name"] as? String, holidayName)
        XCTAssertNotNil((holidaySent["day"] as? String)?.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression), "\(holidaySent)")
        XCTAssertNotNil(holidaySent["yearly"] as? Bool, "\(holidaySent)")
        let christmasWhen = try Self.monthDayWord(month: 12, day: 25) + ", every year"
        XCTAssertTrue(app.staticTexts[christmasWhen].exists, "Christmas Day does not say \"\(christmasWhen)\"")
        XCTAssertFalse(app.staticTexts[Self.noDates].exists)

        // A trip typed, its day picked in the calendar.
        reach(add, app)
        add.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 5), "Add a date opened no form")
        reach(name, app)
        name.tap()
        typeAndWait("Beach trip", into: name)
        dismissKeyboard(app)
        reach(day, app)
        day.tap()
        let calendarShown = app.datePickers.firstMatch
        XCTAssertTrue(calendarShown.waitForExistence(timeout: 5), "the day opened no calendar")
        let cell = dayCell(picked, in: calendarShown, zone: calendar.timeZone)
        if !cell.waitForExistence(timeout: 5) {
            XCTFail("no button for \(pickedDay) in the calendar: \(calendarShown.buttons.allElementsBoundByIndex.map(\.label))")
        }
        cell.tap()
        XCTAssertTrue(calendarShown.waitForNonExistence(timeout: 5), "picking a day did not close the calendar")
        XCTAssertEqual(day.value as? String, Self.written(picked, in: calendar.timeZone, withYear: false))
        reach(save, app)
        save.tap()
        let changeTrip = app.buttons["Change Beach trip"]
        XCTAssertTrue(changeTrip.waitForExistence(timeout: 10), "the trip saved is not listed")
        let tripSent = body(server.requests("POST", "/api/special-dates").last)
        XCTAssertEqual(tripSent["name"] as? String, "Beach trip")
        XCTAssertEqual(tripSent["day"] as? String, pickedDay)
        XCTAssertEqual(tripSent["yearly"] as? Bool, false)
        // The answer's trip is on 2027-01-10, which the list writes as the road does.
        let tripWhen = try Self.roadWord("2027-01-10", today: today)
        XCTAssertTrue(app.staticTexts[tripWhen].exists, "the trip does not say \"\(tripWhen)\"")

        // Change: no holidays; a name of spaces is refused by the server, in the form.
        reach(changeTrip, app)
        changeTrip.tap()
        XCTAssertTrue(app.staticTexts["Change this date"].waitForExistence(timeout: 5), "Change opened no form")
        XCTAssertFalse(app.staticTexts["Pick a holiday, or type your own below."].exists, "holidays offered for a date being changed")
        XCTAssertEqual(name.value as? String, "Beach trip")
        XCTAssertFalse(app.buttons["Change Beach trip"].exists, "the date being changed is still listed")
        reach(name, app)
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        replaceText(in: name, deleting: 10, with: "   ")
        dismissKeyboard(app)
        let saveChanges = app.buttons["Save changes"]
        reach(saveChanges, app)
        saveChanges.tap()
        let blank = app.staticTexts["Give the date a name."].waitForExistence(timeout: 10)
        reach(saveChanges, app)
        snap("weight-date-refused")
        XCTAssertTrue(blank, "the server's refusal was not said")
        XCTAssertEqual(name.value as? String, "   ", "the refused name was not kept")
        reach(name, app)
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        replaceText(in: name, deleting: 3, with: "Lake trip")
        dismissKeyboard(app)
        reach(saveChanges, app)
        saveChanges.tap()
        let changeLake = app.buttons["Change Lake trip"]
        XCTAssertTrue(changeLake.waitForExistence(timeout: 10), "the date changed is not listed")
        let changes = server.requests("PUT", "/api/special-dates/2")
        XCTAssertEqual(changes.count, 2)
        let changeSent = body(changes.last)
        XCTAssertEqual(changeSent["name"] as? String, "Lake trip")
        XCTAssertEqual(changeSent["day"] as? String, "2027-01-10")
        XCTAssertEqual(changeSent["yearly"] as? Bool, false)

        // A date removed meanwhile, in another tab or on another phone.
        reach(changeLake, app)
        changeLake.tap()
        XCTAssertTrue(app.staticTexts["Change this date"].waitForExistence(timeout: 5), "Change opened no form")
        reach(saveChanges, app)
        saveChanges.tap()
        let gone = app.staticTexts["That date is no longer saved."]
        let said = gone.waitForExistence(timeout: 10)
        XCTAssertTrue(waitFor { !changeLake.exists }, "the dates did not load again")
        reachBelowTheClock(done, app)
        snap("weight-date-gone")
        XCTAssertTrue(said, "a date removed meanwhile was not said")
        XCTAssertFalse(app.staticTexts["Change this date"].exists, "the form stayed open")
        XCTAssertTrue(christmas.exists)

        // Remove sends at once; what was said over the editor stays, as on the page.
        let remove = app.buttons["Remove Christmas Day"]
        reach(remove, app)
        remove.tap()
        XCTAssertTrue(app.staticTexts[Self.noDates].waitForExistence(timeout: 10), "the date removed is still listed")
        XCTAssertTrue(gone.exists)

        reachBelowTheClock(done, app)
        done.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 5), "Done did not show the road again")
        XCTAssertFalse(gone.exists, "what was said over the editor stayed after Done")
        XCTAssertTrue(app.staticTexts[Self.editNote].exists)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "POST /api/special-dates 201", "GET /api/weights?today=\(today) 200",
            "POST /api/special-dates 201", "GET /api/weights?today=\(today) 200",
            "PUT /api/special-dates/2 400",
            "PUT /api/special-dates/2 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/special-dates/2 404", "GET /api/weights?today=\(today) 200",
            "DELETE /api/special-dates/1 200", "GET /api/weights?today=\(today) 200",
        ])
    }

    /// The sizes behind Edit: the waist's form opens with the 7-day average as the weight; Save with no
    /// waist sends nothing, and a waist under 20 is refused on the phone in Safari's words; saved, it shows
    /// with what it points to now. The shirt with no size chosen is refused in Safari's words; chosen and
    /// saved, it shows that no smaller size comes before the goal weight; Change opens on it, and Cancel
    /// closes it. Remove takes the waist away at once.
    @MainActor
    func testSizes() throws {
        let server = try startServer(answers, "today-signed-in")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer(
            "GET", "/api/weights",
            try .fixture("weights-several.json", scenario: answers),
            try .fixture("weights-waist.json", scenario: answers),
            try .fixture("weights-sizes.json", scenario: answers),
            try .fixture("weights-shirt-only.json", scenario: answers)
        )
        server.answer("PUT", "/api/waist", try .fixture("waist-saved.json", scenario: answers))
        server.answer("PUT", "/api/shirt", try .fixture("shirt-saved.json", scenario: answers))
        server.answer("DELETE", "/api/waist", try .fixture("waist-removed.json", scenario: answers))
        let app = try openWeight(server)

        let edit = app.buttons["road-edit"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the road has no Edit")
        reach(edit, app)
        edit.tap()

        // The waist.
        let addWaist = app.buttons["Add your waist size"]
        reach(addWaist, app)
        addWaist.tap()
        let waist = app.textFields["waist-size"]
        XCTAssertTrue(waist.waitForExistence(timeout: 5), "no waist field")
        XCTAssertTrue(app.staticTexts["Pants"].exists)
        XCTAssertTrue(app.staticTexts["Enter the waist size on the pants that fit you, and what you weighed when they fitted."].exists)
        XCTAssertEqual(app.textFields["waist-weight"].value as? String, "185.5", "the weight is not the 7-day average")
        let saveWaist = app.buttons["Save waist size"]
        reach(saveWaist, app)
        snap("weight-waist-form")
        saveWaist.tap()
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/waist").isEmpty, "a form with no waist was sent")
        XCTAssertTrue(app.staticTexts["Type your waist size."].waitForExistence(timeout: 5), "an empty waist was not said")
        snap("weight-waist-empty", after: 1)
        reach(waist, app)
        waist.tap()
        typeAndWait("15", into: waist)
        dismissKeyboard(app)
        reach(saveWaist, app)
        saveWaist.tap()
        XCTAssertTrue(app.staticTexts["Value must be greater than or equal to 20"].waitForExistence(timeout: 5), "a waist under 20 was not refused")
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/waist").isEmpty, "a waist under 20 was sent")
        reach(waist, app)
        waist.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        replaceText(in: waist, deleting: 2, with: "36.5")
        dismissKeyboard(app)
        reach(saveWaist, app)
        saveWaist.tap()
        let waistShown = app.staticTexts["Pants size 36.5 at 185.5 lb. About 36.5 in now."]
        XCTAssertTrue(waistShown.waitForExistence(timeout: 10), "the waist saved is not shown")
        let waistSent = body(server.requests("PUT", "/api/waist").first)
        XCTAssertEqual(waistSent["waist_in"] as? Double, 36.5)
        XCTAssertEqual(waistSent["weight_lb"] as? Double, 185.5)
        XCTAssertEqual(waistSent.count, 2, "\(waistSent)")

        // The shirt.
        let addShirt = app.buttons["Add your shirt size"]
        reach(addShirt, app)
        addShirt.tap()
        let saveShirt = app.buttons["Save shirt size"]
        reach(saveShirt, app)
        saveShirt.tap()
        XCTAssertTrue(app.staticTexts["Select an item in the list"].waitForExistence(timeout: 5), "a shirt with no size was not refused")
        pause(1)
        XCTAssertTrue(server.requests("PUT", "/api/shirt").isEmpty, "a shirt with no size was sent")
        chooseShirtSize("XL", app)
        reach(saveShirt, app)
        saveShirt.tap()
        let shirtShown = app.staticTexts["Shirt size XL at 185.5 lb."]
        XCTAssertTrue(shirtShown.waitForExistence(timeout: 10), "the shirt saved is not shown")
        XCTAssertTrue(app.staticTexts["No smaller size comes before your goal weight."].exists)
        let shirtSent = body(server.requests("PUT", "/api/shirt").first)
        XCTAssertEqual(shirtSent["size"] as? String, "XL")
        XCTAssertEqual(shirtSent["weight_lb"] as? Double, 185.5)
        XCTAssertEqual(shirtSent.count, 2, "\(shirtSent)")
        reach(shirtShown, app)
        snap("weight-sizes")

        // Change opens on the size given; Cancel closes it with nothing sent.
        let changeShirt = app.buttons["Change your shirt size"]
        reach(changeShirt, app)
        changeShirt.tap()
        let menu = shirtMenu(app, showing: "XL")
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "Change opened no form")
        XCTAssertTrue("\(menu.label) \(menu.value as? String ?? "")".contains("XL"), "the form does not open on XL: \(menu.label)")
        let cancel = app.buttons["shirt-cancel"]
        reach(cancel, app)
        cancel.tap()
        XCTAssertTrue(shirtShown.waitForExistence(timeout: 5), "Cancel did not close the form")

        let removeWaist = app.buttons["Remove your waist size"]
        reach(removeWaist, app)
        removeWaist.tap()
        XCTAssertTrue(addWaist.waitForExistence(timeout: 10), "the waist removed is still shown")
        XCTAssertFalse(waistShown.exists)
        XCTAssertTrue(shirtShown.exists, "the shirt went with the waist")

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/waist 200", "GET /api/weights?today=\(today) 200",
            "PUT /api/shirt 200", "GET /api/weights?today=\(today) 200",
            "DELETE /api/waist 200", "GET /api/weights?today=\(today) 200",
        ])
    }

    // MARK: Helpers

    /// The road's last note while nothing has been added behind Edit.
    private static let editNote = "Add your own dates, such as a holiday or a trip, and your clothing sizes, with Edit."
    /// What the editor says with no special dates.
    private static let noDates = "A holiday, a trip, a birthday. Each shows on your road with the weight your goal line has that day."

    /// Launches signed in, with any other launch-environment settings in `environment`, waits for Today,
    /// and selects the Weight tab.
    @MainActor
    private func openWeight(_ server: StubServer, environment: [String: String] = [:]) throws -> XCUIApplication {
        let app = launchApp(server, token: token, environment: environment)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        let tab = app.tabBars.buttons["Weight"]
        XCTAssertTrue(tab.exists, "no Weight tab")
        tab.tap()
        XCTAssertTrue(waitFor { !server.requests("GET", "/api/weights").isEmpty }, "the Weight tab asked for no weigh-ins")
        return app
    }

    /// The calendar's button for the day `date` falls on in `zone`: one whose label holds the month and day
    /// as the phone writes them ("November 15", with anything before it and no digit straight after), or,
    /// failing that, one labelled with the day's number alone. Apple does not document the labels.
    @MainActor
    private func dayCell(_ date: Date, in picker: XCUIElement, zone: TimeZone) -> XCUIElement {
        let formatter = DateFormatter()
        formatter.timeZone = zone
        formatter.setLocalizedDateFormatFromTemplate("MMMMd")
        let words = NSRegularExpression.escapedPattern(for: formatter.string(from: date))
        let named = picker.buttons.matching(NSPredicate(format: "label MATCHES %@", ".*\(words)(\\D.*)?")).firstMatch
        if named.waitForExistence(timeout: 3) { return named }
        formatter.dateFormat = "d"
        return picker.buttons.matching(NSPredicate(format: "label == %@", formatter.string(from: date))).firstMatch
    }

    /// The day `date` falls on in `calendar`'s zone, "YYYY-MM-DD", as `Days.localDay` writes it.
    private static func day(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }

    /// A day as the Weight screen writes a date for people, in `zone`: a short weekday, month and day
    /// ("Sun, Nov 15"), and the year too when asked, with the style `WeightView` uses.
    private static func written(_ date: Date, in zone: TimeZone, withYear: Bool) -> String {
        var style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
        if withYear { style = style.year() }
        style.timeZone = zone
        return date.formatted(style)
    }

    /// Selects Today, then Weight again, which starts the Weight screen again and asks for the weigh-ins,
    /// answered from now on with `fixture`.
    @MainActor
    private func selectWeightAgain(_ app: XCUIApplication, _ server: StubServer, _ fixture: String) throws {
        try selectWeightAgain(app, server, answer: .fixture(fixture, scenario: answers))
    }

    @MainActor
    private func selectWeightAgain(_ app: XCUIApplication, _ server: StubServer, answer: StubAnswer) throws {
        let asked = server.requests("GET", "/api/weights").count
        server.answer("GET", "/api/weights", answer)
        app.tabBars.buttons["Today"].tap()
        app.tabBars.buttons["Weight"].tap()
        XCTAssertTrue(waitFor { server.requests("GET", "/api/weights").count > asked }, "selecting Weight again asked for no weigh-ins")
    }

    /// `fixture`'s answer with its road in a state this version does not know ("paused"), as a later
    /// server could send.
    private func laterRoad(_ fixture: String) throws -> StubAnswer {
        var answer = try StubAnswer.fixture(fixture, scenario: answers)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: answer.body) as? [String: Any])
        var road = try XCTUnwrap(object["road"] as? [String: Any])
        road["state"] = "paused"
        object["road"] = road
        answer.body = try JSONSerialization.data(withJSONObject: object)
        return answer
    }

    /// `reach`, then scrolls up until `element` is clear of the clock at the top of the screen. `reach`
    /// checks only the tab bar, so it takes an element under the clock for reachable, but a tap there does
    /// not press it: Done in the editor's head was left there and not pressed in the simulator run of
    /// 2026-12-09.
    @MainActor
    private func reachBelowTheClock(_ element: XCUIElement, _ app: XCUIApplication) {
        reach(element, app)
        let clear = app.windows.firstMatch.frame.minY + 100
        for _ in 0..<5 {
            if element.frame.minY >= clear { break }
            app.swipeDown()
        }
        XCTAssertGreaterThanOrEqual(element.frame.minY, clear, "\(element) is still under the clock")
    }

    /// Closes the keyboard with the Done over it.
    @MainActor
    private func dismissKeyboard(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
    }

    /// The shirt size's choice: a menu button, found by its identifier, or by its name or what it shows
    /// (`showing`) if iOS did not keep the identifier on it.
    @MainActor
    private func shirtMenu(_ app: XCUIApplication, showing: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@ OR label == %@", "shirt-size", showing, "Shirt size")).firstMatch
    }

    /// Chooses a shirt size from its menu. The menu's choices are buttons or menu items, as iOS shows them.
    @MainActor
    private func chooseShirtSize(_ size: String, _ app: XCUIApplication) {
        let menu = shirtMenu(app, showing: "Choose")
        reach(menu, app)
        menu.tap()
        let asButton = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", size, "shirt-size")).firstMatch
        let asItem = app.menuItems[size]
        XCTAssertTrue(waitFor(timeout: 5) { asButton.exists || asItem.exists }, "the shirt sizes did not open")
        (asItem.exists ? asItem : asButton).tap()
    }

    /// A day as the road writes it (`written` in WeightRoadView): a short weekday, month and day, with its
    /// year when it is not in today's (`RoadCard.showsYear`).
    private static func roadWord(_ day: String, today: String) throws -> String {
        let calendar = Calendar(identifier: .gregorian)
        let parts = day.split(separator: "-").compactMap { Int($0) }
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])))
        return written(date, in: calendar.timeZone, withYear: day.prefix(4) != today.prefix(4))
    }

    /// What the road says under a weight not reached yet: its day, and "Was due" once that day is gone.
    private static func ahead(_ day: String, today: String) throws -> String {
        let word = try roadWord(day, today: today)
        return day < today ? "Was due \(word)" : word
    }

    /// A month and day as the editor writes a date that repeats every year (`monthDay` in WeightRoadView):
    /// "Dec 25".
    private static func monthDayWord(month: Int, day: Int) throws -> String {
        let calendar = Calendar(identifier: .gregorian)
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: 2000, month: month, day: day)))
        var style = Date.FormatStyle.dateTime.month(.abbreviated).day()
        style.timeZone = calendar.timeZone
        return date.formatted(style)
    }

    /// What the road says under a special date: "Today" on its day, else the day.
    private static func dateWord(_ day: String, today: String) throws -> String {
        try day == today ? "Today" : roadWord(day, today: today)
    }

    /// How a log entry writes its day (`entryDay` in WeightView, the page's `dayLabel`), in the phone's
    /// zone: "Today", "Yesterday", or the date, never with its year.
    private static func entryWord(_ day: String, today: String) throws -> String {
        let calendar = Calendar(identifier: .gregorian)
        let parts = day.split(separator: "-").compactMap { Int($0) }
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])))
        let dayAfter = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: date))
        if day == today { return "Today" }
        if Self.day(dayAfter, calendar) == today { return "Yesterday" }
        return written(date, in: calendar.timeZone, withYear: false)
    }
}
