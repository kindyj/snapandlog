import XCTest

/// The daily calorie goal in Settings (`GoalCard`, A9 of #31), on the real server's answers kept in
/// Fixtures/goal-answers (printed on 2026-12-19; GoalAnswers.swift in the core's tests has the same; one is
/// written by hand, `plan-by-date-fast.json`, for a pace above 1% a week, which
/// the earlier ones do not have; and Settings' AI estimates in Fixtures/settings-answers), and Weight's "Set a goal weight", which opens it. The app saves to the phone's own date, so the day's path
/// and the plan's start are worked out from the date of the run.
final class GoalTests: ScreenshotTestCase {
    private let token = "a-made-up-token-for-the-ui-tests"
    private let answers = "goal-answers"

    /// A number chosen: refused on the phone in Safari's words below 500, nothing sent; then saved, and
    /// Today shows the new goal. Selecting Settings again starts the card again, what was typed gone.
    @MainActor
    func testANumberChosen() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: answers))
        server.answer(
            "GET", "/api/days/\(today)",
            try .fixture("day-before.json", scenario: answers), try .fixture("day-after.json", scenario: answers)
        )
        server.answer("PUT", "/api/me", try .fixture("fixed-1800.json", scenario: answers))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["2,000 left of 2,000"].waitForExistence(timeout: 30), "Today did not load")

        app.tabBars.buttons["Settings"].tap()
        let calories = app.textFields["goal-calories"]
        let shown = calories.waitForExistence(timeout: 10)
        snap("settings-goal-fixed", after: 1)
        XCTAssertTrue(shown, "Settings has no calorie goal")
        XCTAssertEqual(calories.label, "Calories a day")
        XCTAssertEqual(calories.value as? String, "2000")
        XCTAssertTrue(shows(menu("goal-mode", "Daily calorie goal", "A number I choose", app), "A number I choose"))
        XCTAssertFalse(app.textFields["goal-feet"].exists, "the plan's fields with a number chosen")

        // Below the field's minimum: Safari's words, and nothing sent.
        replace(in: calories, with: "450", app)
        save(app)
        let refused = app.staticTexts["Value must be greater than or equal to 500"].waitForExistence(timeout: 5)
        snap("settings-goal-too-small")
        XCTAssertTrue(refused, "a goal below 500 was not refused")
        XCTAssertTrue(server.requests("PUT", "/api/me").isEmpty, "a goal below 500 was sent")

        // Emptied: it is said, the refusal before is not, and it goes once a number is typed.
        replace(in: calories, with: "", app)
        save(app)
        let none = app.staticTexts["Type the calories a day."]
        XCTAssertTrue(none.waitForExistence(timeout: 5), "an empty number was not said")
        XCTAssertFalse(app.staticTexts["Value must be greater than or equal to 500"].exists, "the refusal before is still said")
        snap("settings-goal-calories-empty", after: 1)
        XCTAssertTrue(server.requests("PUT", "/api/me").isEmpty, "an empty goal was sent")
        replace(in: calories, with: "1800", app)
        XCTAssertFalse(none.exists, "it is still said of a number that is typed")

        // Saved: the card starts again from the answer, nothing said.
        save(app)
        let saved = waitFor(timeout: 15) { server.answered.contains { $0.method == "PUT" && $0.target == "/api/me" } }
        snap("settings-goal-saved", after: 1)
        XCTAssertTrue(saved, "the goal was not saved")
        // The busy screen covers the tabs until the answer has been read.
        XCTAssertTrue(waitFor { !app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving…")).firstMatch.exists }, "the busy screen stayed")
        XCTAssertEqual(calories.value as? String, "1800")
        let put = server.requests("PUT", "/api/me").first
        XCTAssertEqual(body(put).count, 1, "more than the goal was sent: \(body(put))")
        XCTAssertEqual(body(put)["calorie_goal"] as? Double, 1800)
        XCTAssertEqual(put?.header("Authorization"), "Bearer \(token)")

        // Today asks for its day again each time its tab appears (`.task(id: day)`), with the day's goal.
        app.tabBars.buttons["Today"].tap()
        let newGoal = app.staticTexts["1,800 left of 1,800"].waitForExistence(timeout: 10)
        snap("today-goal-changed")
        XCTAssertTrue(newGoal, "Today still shows the goal before")

        // Typed and not saved: gone when Settings is selected again.
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(calories.waitForExistence(timeout: 10))
        replace(in: calories, with: "1700", app)
        closeKeyboard(app)
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["1,800 left of 1,800"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(waitFor { calories.exists && calories.value as? String == "1800" }, "the card did not start again: \(String(describing: calories.value))")

        // After the save, only the day was asked for, once each time Today's tab appeared (seen in the
        // simulator; Apple does not document when a tab's view appears again, so how often is not counted),
        // and the AI estimates once for each selection of Settings.
        XCTAssertTrue(waitFor { server.requests("GET", "/api/usage").count == 3 }, "Settings did not ask for its AI estimates at each selection")
        let asked = sent(server)
        XCTAssertEqual(Array(asked.prefix(4)), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200", "PUT /api/me 200"])
        XCTAssertEqual(Set(asked.dropFirst(4)), ["GET /api/days/\(today) 200", "GET /api/usage 200"], "Today did not ask for its day again, or something else was sent")
        XCTAssertEqual(asked.filter { $0 == "GET /api/usage 200" }.count, 3)
    }

    /// An empty birth year on the long form, with the suggested goal weights shown: what is missing is
    /// said where it can be seen, above the keyboard, and goes once the year is typed, or once the goal is
    /// a number, which has no birth year.
    @MainActor
    func testAMissingFieldIsInSightAndGoes() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-pat.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-before.json", scenario: answers))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(app.textFields["goal-calories"].waitForExistence(timeout: 10), "Settings has no calorie goal")

        choose("Worked out from my weight", in: menu("goal-mode", "Daily calorie goal", "A number I choose", app), app)
        let feet = app.textFields["goal-feet"]
        XCTAssertTrue(feet.waitForExistence(timeout: 5), "the plan's fields did not show")
        choose("Male", in: menu("goal-sex", "Sex", "Choose…", app), app)
        replace(in: feet, with: "5", app)
        replace(in: app.textFields["goal-inches"], with: "10", app)
        closeKeyboard(app)
        XCTAssertTrue(app.buttons["goal-suggestion-1"].waitForExistence(timeout: 5), "no goal weights are suggested")

        save(app)
        let birthYear = app.textFields["goal-birth-year"]
        XCTAssertTrue(waitFor(timeout: 5) { birthYear.holdsTheCursor }, "an empty birth year did not take the cursor")
        let words = app.staticTexts["Type your birth year."]
        XCTAssertTrue(words.waitForExistence(timeout: 5), "an empty birth year was not said")
        pause(1)
        snap("settings-goal-birth-year-suggestions")
        XCTAssertLessThan(words.frame.maxY, app.toolbars.buttons["Done"].frame.minY, "what is missing is under the keyboard")
        XCTAssertGreaterThan(words.frame.minY, 62, "what is missing is above the screen")
        typeAndWait("1990", into: birthYear)
        XCTAssertFalse(words.exists, "it is still said of a year that is typed")

        replace(in: birthYear, with: "", app)
        save(app)
        XCTAssertTrue(words.waitForExistence(timeout: 5), "an empty birth year was not said again")
        closeKeyboard(app)
        choose("A number I choose", in: menu("goal-mode", "Daily calorie goal", "Worked out from my weight", app), app)
        XCTAssertTrue(waitFor { !words.exists }, "it is still said with no birth year on the form")
    }

    /// The calculated plan from nothing: each empty field in turn is where Save takes the person (the sex
    /// refused in Safari's words, the cursor in the birth year, then in the height), a birth year still to
    /// come refused in Safari's words, the goal weights suggested for a man's height, one tapped; then
    /// saved.
    @MainActor
    func testAPlanFromNothing() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-pat.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-before.json", scenario: answers))
        server.answer("PUT", "/api/plan", try .fixture("plan-pat.json", scenario: answers))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(app.textFields["goal-calories"].waitForExistence(timeout: 10), "Settings has no calorie goal")

        choose("Worked out from my weight", in: menu("goal-mode", "Daily calorie goal", "A number I choose", app), app)
        let feet = app.textFields["goal-feet"]
        XCTAssertTrue(feet.waitForExistence(timeout: 5), "the plan's fields did not show")
        XCTAssertFalse(app.textFields["goal-calories"].exists)
        let intro = "The goal is what you burn in a day, less what it takes to lose weight at the pace you pick. "
            + "It follows your 7-day average weight, so log your weight on the Weight tab. For adults only."
        // By its label: a query by text longer than 128 characters throws.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", intro)).firstMatch.exists)
        let equation = "What you burn is estimated with the Mifflin-St Jeor equation, from your weight, height, age and sex, times a factor for your activity."
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", equation)).firstMatch.exists, "the equation is not named")
        let source = app.descendants(matching: .any).matching(identifier: "goal-equation-source").firstMatch
        XCTAssertTrue(source.exists, "the equation's source is not linked")
        XCTAssertEqual(source.label, "Source: Mifflin and others, American Journal of Clinical Nutrition, 1990")
        let doctor = "This is not medical advice: talk to a doctor or dietitian before you change how you eat, above all if you are pregnant or breastfeeding, "
            + "have or have had an eating disorder, have diabetes or another condition that food affects, or take a medicine that diet affects."
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", doctor)).firstMatch.exists, "the line to ask a doctor is not shown")
        XCTAssertEqual(app.textFields["goal-weight"].label, "Goal weight (lb, optional)")
        let birthYear = app.textFields["goal-birth-year"]
        XCTAssertEqual(birthYear.label, "Birth year")
        XCTAssertEqual(app.buttons["goal-start-day"].value as? String, Self.written(today))
        XCTAssertTrue(shows(menu("goal-activity", "Activity", "Light: 1 to 3 days a week", app), "Light: 1 to 3 days a week"))
        XCTAssertTrue(shows(menu("goal-pace", "Pace", "Lose 0.5% a week", app), "Lose 0.5% a week"))
        XCTAssertFalse(app.buttons["goal-suggestion-0"].exists, "goal weights suggested with no sex or height")
        reach(feet, app)
        snap("settings-goal-plan-empty")

        // No sex chosen: Safari's words.
        save(app)
        XCTAssertTrue(app.staticTexts["Select an item in the list"].waitForExistence(timeout: 5), "no sex chosen was not refused")
        choose("Male", in: menu("goal-sex", "Sex", "Choose…", app), app)

        // No birth year: the cursor in it.
        save(app)
        let asked = waitFor(timeout: 5) { birthYear.holdsTheCursor }
        pause(1)
        snap("settings-goal-birth-year")
        XCTAssertTrue(asked, "an empty birth year did not take the cursor")
        let noYear = app.staticTexts["Type your birth year."]
        XCTAssertTrue(noYear.exists, "an empty birth year was not said")
        XCTAssertLessThan(noYear.frame.maxY, app.toolbars.buttons["Done"].frame.minY, "what is missing is under the keyboard's Done")
        // Its label, above it, is in view too: what scrolls past the page's top, about 62 points down, is covered.
        XCTAssertGreaterThan(birthYear.frame.minY, 90, "the birth year's label is off the top of the page")

        // A year still to come: Safari's words.
        let thisYear = try XCTUnwrap(Int(today.prefix(4)))
        typeAndWait(String(thisYear + 1), into: birthYear)
        save(app)
        let why = app.staticTexts["Value must be less than or equal to \(thisYear)"]
        let refused = why.waitForExistence(timeout: 5) && waitFor(timeout: 5) { birthYear.holdsTheCursor }
        pause(1)
        snap("settings-goal-birth-year-to-come")
        XCTAssertTrue(refused, "a birth year still to come was not refused")
        XCTAssertGreaterThan(birthYear.frame.minY, 90, "the birth year's label is off the top of the page")
        XCTAssertLessThan(why.frame.maxY, app.toolbars.buttons["Done"].frame.minY, "why it was refused is under the keyboard's Done")
        XCTAssertTrue(server.requests("PUT", "/api/plan").isEmpty, "a plan with no birth year was sent")
        replace(in: birthYear, with: "1990", app)

        // No height: the cursor in it. Typed, the goal weights for it are offered.
        save(app)
        XCTAssertTrue(waitFor(timeout: 5) { feet.holdsTheCursor }, "an empty height did not take the cursor")
        XCTAssertTrue(app.staticTexts["Type your height in feet."].exists, "an empty height was not said")
        XCTAssertTrue(server.requests("PUT", "/api/plan").isEmpty, "a plan with no height was sent")
        typeAndWait("5", into: feet)
        let inches = app.textFields["goal-inches"]
        inches.tap()
        typeAndWait("10", into: inches)
        closeKeyboard(app)
        let suggested = app.buttons["goal-suggestion-1"]
        reach(suggested, app)
        snap("settings-goal-suggestions")
        XCTAssertTrue(app.staticTexts["Suggested goal weights for your height. Tap one to use it."].exists)
        XCTAssertEqual(app.buttons["goal-suggestion-0"].label, "172 lb, 5% body fat")
        XCTAssertEqual(suggested.label, "180 lb, 10% body fat")
        XCTAssertEqual(app.buttons["goal-suggestion-2"].label, "189 lb, 15% body fat")
        suggested.tap()
        XCTAssertEqual(app.textFields["goal-weight"].value as? String, "180")

        // Saved as the page sends it, the plan starting today; the card starts again from the answer.
        save(app)
        let put = server.waitForRequest("PUT", "/api/plan")
        XCTAssertNotNil(put, "the plan was not sent")
        let sentPlan = body(put)
        XCTAssertEqual(Set(sentPlan.keys), ["sex", "birth_year", "height_in", "activity", "pace_pct", "goal_weight_lb", "start_day"])
        XCTAssertEqual(sentPlan["sex"] as? String, "male")
        XCTAssertEqual(sentPlan["birth_year"] as? Double, 1990)
        XCTAssertEqual(sentPlan["height_in"] as? Double, 70)
        XCTAssertEqual(sentPlan["activity"] as? Double, 1.375)
        XCTAssertEqual(sentPlan["pace_pct"] as? Double, 0.5)
        XCTAssertEqual(sentPlan["goal_weight_lb"] as? Double, 180)
        XCTAssertEqual(sentPlan["start_day"] as? String, today)
        // The answer's start (2026-12-19, the day it was printed) is the card's from then on.
        let started = waitFor(timeout: 15) { app.buttons["goal-start-day"].value as? String == Self.written("2026-12-19") }
        snap("settings-goal-plan-saved", after: 1)
        XCTAssertTrue(started, "the card did not start again from the answer")
        XCTAssertFalse(app.staticTexts["Select an item in the list"].exists, "the refusal was still said")
        XCTAssertTrue(shows(menu("goal-mode", "Daily calorie goal", "Worked out from my weight", app), "Worked out from my weight"))
        XCTAssertEqual(feet.value as? String, "5")
        XCTAssertEqual(inches.value as? String, "10")

        XCTAssertEqual(sent(server), ["GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200", "PUT /api/plan 200"])
    }

    /// A plan with a goal day: the day is required, from its calendar; a day that needs more than 1% a week
    /// saved at the pace the server worked out, said with "That is faster than usually advised."; a later
    /// day saved at 0.5%, said with no warning. Then a number chosen again ends the plan.
    @MainActor
    func testAGoalDayThenANumberAgain() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let now = Date()
        let today = TodayTests.day(0)
        let month = calendar.dateComponents([.year, .month], from: try XCTUnwrap(calendar.date(byAdding: .month, value: 1, to: now)))
        let tooSoon = try XCTUnwrap(calendar.date(from: DateComponents(year: month.year, month: month.month, day: 15)))
        let later = try XCTUnwrap(calendar.date(byAdding: .month, value: 1, to: tooSoon))
        // The fast answer's goal day is in 2027-01, and the calendar opens on the month of the day the card holds:
        // so `later` is this many months after the one it opens on.
        let fastMonth = try XCTUnwrap(calendar.date(from: DateComponents(year: 2027, month: 1, day: 1)))
        let laterMonth = calendar.dateComponents([.year, .month], from: later)
        let laterMonthStart = try XCTUnwrap(calendar.date(from: DateComponents(year: laterMonth.year, month: laterMonth.month, day: 1)))
        let monthsAfterFast = try XCTUnwrap(calendar.dateComponents([.month], from: fastMonth, to: laterMonthStart).month)

        let server = try startServer(answers, "settings-answers")
        server.answer("GET", "/api/me", try .fixture("me-kim.json", scenario: answers))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-before.json", scenario: answers))
        server.answer(
            "PUT", "/api/plan",
            try .fixture("plan-by-date-fast.json", scenario: answers), try .fixture("plan-by-date.json", scenario: answers)
        )
        server.answer("PUT", "/api/me", try .fixture("fixed-1900.json", scenario: answers))
        server.answer("DELETE", "/api/plan", try .fixture("plan-ended.json", scenario: answers))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        app.tabBars.buttons["Settings"].tap()

        // The plan as the account has it.
        let feet = app.textFields["goal-feet"]
        XCTAssertTrue(feet.waitForExistence(timeout: 10), "the plan is not shown")
        XCTAssertEqual(feet.value as? String, "5")
        XCTAssertEqual(app.textFields["goal-inches"].value as? String, "5.5")
        XCTAssertEqual(app.textFields["goal-weight"].value as? String, "150")
        XCTAssertEqual(app.textFields["goal-birth-year"].value as? String, "1985")
        XCTAssertEqual(app.buttons["goal-start-day"].value as? String, Self.written("2026-12-01"))
        XCTAssertTrue(shows(menu("goal-sex", "Sex", "Female", app), "Female"))
        XCTAssertTrue(shows(menu("goal-activity", "Activity", "Moderate: 3 to 5 days a week", app), "Moderate: 3 to 5 days a week"))
        XCTAssertFalse(app.buttons["goal-suggestion-0"].exists, "goal weights suggested to a woman")
        snap("settings-goal-plan", after: 1)

        // By a date: the day is required, and so is the goal weight.
        choose("Reach my goal weight by a date", in: menu("goal-pace", "Pace", "Lose 0.5% a week", app), app)
        let goalDay = app.buttons["goal-day"]
        XCTAssertTrue(goalDay.waitForExistence(timeout: 5), "no day to reach the goal weight by")
        XCTAssertEqual(goalDay.value as? String, "Choose a day")
        XCTAssertEqual(app.textFields["goal-weight"].label, "Goal weight (lb)")
        let workedOut = "The pace is worked out when you save, from your weight when the plan starts. Above 1% a week, it says so."
        XCTAssertEqual(app.staticTexts["goal-pace-line"].label, workedOut)
        reach(goalDay, app)
        snap("settings-goal-by-date")

        // Save: the empty day's calendar opens; the 15th of next month picked.
        save(app)
        pick(tooSoon, nextMonths: 1, app)
        XCTAssertEqual(goalDay.value as? String, Self.written(Self.day(tooSoon, calendar)))
        save(app)
        // The server saves it at the pace it worked out, above 1% a week, and the line says so.
        let fastLine = "That works out to losing 2.01% of your weight a week. That is faster than usually advised."
        let said = waitFor(timeout: 10) { app.staticTexts["goal-pace-line"].exists && app.staticTexts["goal-pace-line"].label == fastLine }
        snap("settings-goal-by-date-fast", after: 1)
        XCTAssertTrue(said, "the pace above 1% a week was not said with its warning")
        XCTAssertEqual(goalDay.value as? String, Self.written("2027-01-15"), "the card did not start again from the answer")
        let first = body(server.requests("PUT", "/api/plan").first)
        XCTAssertEqual(Set(first.keys), ["sex", "birth_year", "height_in", "activity", "goal_day", "goal_weight_lb", "start_day"])
        XCTAssertEqual(first["goal_day"] as? String, Self.day(tooSoon, calendar))
        XCTAssertEqual(first["sex"] as? String, "female")
        XCTAssertEqual(first["birth_year"] as? Double, 1985)
        XCTAssertEqual(first["height_in"] as? Double, 65.5)
        XCTAssertEqual(first["activity"] as? Double, 1.55)
        XCTAssertEqual(first["goal_weight_lb"] as? Double, 150)
        XCTAssertEqual(first["start_day"] as? String, "2026-12-01")

        // A later day: saved, and the pace the server worked out, 0.5%, is said under the day with no warning.
        reach(goalDay, app)
        goalDay.tap()
        pick(later, nextMonths: monthsAfterFast, app)
        save(app)
        let slower = "That works out to losing 0.5% of your weight a week."
        let worked = waitFor(timeout: 15) { app.staticTexts["goal-pace-line"].exists && app.staticTexts["goal-pace-line"].label == slower }
        snap("settings-goal-by-date-saved", after: 1)
        XCTAssertTrue(worked, "the pace worked out is not said")
        XCTAssertEqual(app.staticTexts["goal-pace-line"].label, slower)
        XCTAssertFalse(app.staticTexts[fastLine].exists, "the warning was still said")
        XCTAssertEqual(goalDay.value as? String, Self.written("2027-06-01"), "the card did not start again from the answer")
        XCTAssertEqual(body(server.requests("PUT", "/api/plan").last)["goal_day"] as? String, Self.day(later, calendar))

        // A number again: PUT /api/me, then the plan ended, as its answer still had one on.
        choose("A number I choose", in: menu("goal-mode", "Daily calorie goal", "Worked out from my weight", app), app)
        let calories = app.textFields["goal-calories"]
        XCTAssertTrue(calories.waitForExistence(timeout: 5))
        XCTAssertEqual(calories.value as? String, "2000")
        replace(in: calories, with: "1900", app)
        save(app)
        let ended = waitFor(timeout: 15) { server.answered.contains { $0.method == "DELETE" && $0.target == "/api/plan" } }
        snap("settings-goal-plan-ended", after: 1)
        XCTAssertTrue(ended, "the plan was not ended")
        // The busy screen is up until the answer has been read.
        XCTAssertTrue(waitFor { !app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Saving…")).firstMatch.exists }, "the busy screen stayed")
        XCTAssertEqual(calories.value as? String, "1900")
        XCTAssertEqual(body(server.requests("PUT", "/api/me").first)["calorie_goal"] as? Double, 1900)

        XCTAssertEqual(sent(server), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/usage 200",
            "PUT /api/plan 200", "PUT /api/plan 200",
            "PUT /api/me 200", "DELETE /api/plan 200",
        ])
    }

    /// Weight's "Set a goal weight", for an account made with Sign in with Apple alone, which cannot sign
    /// in on the website: Settings, on the plan, with the cursor in the goal weight. Selected again,
    /// Settings starts the card from the account, which has no plan.
    @MainActor
    func testSetAGoalWeightOpensSettingsAtIt() throws {
        let server = try startServer(answers, "settings-answers")
        let today = TodayTests.day(0)
        server.answer("GET", "/api/me", try .fixture("me-apple.json", scenario: "apple-answers"))
        server.answer("GET", "/api/days/\(today)", try .fixture("day-empty.json", scenario: "today-answers"))
        server.answer("GET", "/api/weights", try .fixture("weights-road-no-goal.json", scenario: "weight-answers"))
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30), "Today did not load")
        app.tabBars.buttons["Weight"].tap()

        let setGoal = app.buttons["road-set-goal-weight"]
        XCTAssertTrue(setGoal.waitForExistence(timeout: 10), "no Set a goal weight with no goal weight")
        XCTAssertEqual(setGoal.label, "Set a goal weight")
        reach(setGoal, app)
        snap("weight-road-set-goal-weight", after: 1)
        setGoal.tap()

        let goalWeight = app.textFields["goal-weight"]
        XCTAssertTrue(goalWeight.waitForExistence(timeout: 10), "Settings did not open on the plan")
        let focused = waitFor(timeout: 5) { goalWeight.holdsTheCursor }
        snap("settings-goal-weight-asked", after: 1)
        XCTAssertTrue(focused, "the cursor is not in the goal weight")
        XCTAssertTrue(app.tabBars.buttons["Settings"].isSelected, "Settings is not the tab selected")
        XCTAssertEqual(goalWeight.label, "Goal weight (lb, optional)")
        XCTAssertTrue(shows(menu("goal-mode", "Daily calorie goal", "Worked out from my weight", app), "Worked out from my weight"))

        // Selected again: the account's own goal, a number. The keyboard comes up after the cursor.
        _ = app.toolbars.buttons["Done"].waitForExistence(timeout: 5)
        closeKeyboard(app)
        app.tabBars.buttons["Today"].tap()
        app.tabBars.buttons["Settings"].tap()
        XCTAssertTrue(app.textFields["goal-calories"].waitForExistence(timeout: 10), "Settings stayed on the plan")
        XCTAssertFalse(goalWeight.exists)

        // Back on Today, its day may be asked for again (not counted); Settings asks for its AI estimates
        // each time it is selected, by "Set a goal weight" too.
        XCTAssertTrue(waitFor { server.requests("GET", "/api/usage").count == 2 }, "Settings did not ask for its AI estimates at each selection")
        let asked = sent(server)
        XCTAssertEqual(Array(asked.prefix(4)), [
            "GET /api/me 200", "GET /api/days/\(today) 200", "GET /api/weights?today=\(today) 200", "GET /api/usage 200",
        ])
        XCTAssertTrue(Set(asked.dropFirst(4)).isSubset(of: ["GET /api/days/\(today) 200", "GET /api/usage 200"]), "something else was sent: \(asked)")
        XCTAssertEqual(asked.filter { $0 == "GET /api/usage 200" }.count, 2)
    }

    // MARK: Helpers

    /// A menu (a `<select>`): found by its identifier, or by its name or the choice it shows (`showing`),
    /// if iOS did not keep the identifier on it.
    @MainActor
    private func menu(_ id: String, _ name: String, _ showing: String, _ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@ OR label == %@", id, name, showing)).firstMatch
    }

    /// The menu shows `words`, in its label or its value.
    @MainActor
    private func shows(_ menu: XCUIElement, _ words: String) -> Bool {
        menu.exists && (menu.label.contains(words) || (menu.value as? String)?.contains(words) == true)
    }

    /// Chooses `words` from a menu. The choices are buttons or menu items, as iOS shows them.
    @MainActor
    private func choose(_ words: String, in menu: XCUIElement, _ app: XCUIApplication) {
        reach(menu, app)
        menu.tap()
        let asItem = app.menuItems[words]
        let asButton = app.buttons.matching(NSPredicate(format: "label == %@", words)).element(boundBy: 0)
        XCTAssertTrue(waitFor(timeout: 5) { asItem.exists || asButton.exists }, "the menu did not offer \(words)")
        (asItem.exists ? asItem : asButton).tap()
        XCTAssertTrue(waitFor(timeout: 5) { !asItem.exists }, "the menu did not close")
    }

    /// Puts `text` in place of what a field holds: the cursor at its end, its characters deleted.
    @MainActor
    private func replace(in field: XCUIElement, with text: String, _ app: XCUIApplication) {
        reach(field, app)
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let held = (field.value as? String) ?? ""
        replaceText(in: field, deleting: held.count, with: text)
    }

    /// Closes the keyboard: the Done over it, or else a drag down the page, which puts it away.
    @MainActor
    private func closeKeyboard(_ app: XCUIApplication) {
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        }
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "the keyboard did not close")
    }

    /// Save goal, with the keyboard put away first so it is not under it.
    @MainActor
    private func save(_ app: XCUIApplication) {
        closeKeyboard(app)
        let save = app.buttons["Save goal"]
        reach(save, app)
        save.tap()
    }

    /// Picks `date` in the calendar open, `nextMonths` months after the month it opens on (the field's).
    @MainActor
    private func pick(_ date: Date, nextMonths: Int, _ app: XCUIApplication) {
        let picker = app.datePickers.firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "no calendar opened")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let next = picker.buttons["Next Month"]
        if !next.waitForExistence(timeout: 5) {
            XCTFail("no Next Month button in the calendar: \(picker.buttons.allElementsBoundByIndex.map(\.label))")
            return
        }
        for _ in 0..<nextMonths {
            next.tap()
        }
        let cell = dayCell(date, in: picker, zone: calendar.timeZone)
        if !cell.waitForExistence(timeout: 5) {
            XCTFail("no button for \(Self.day(date, calendar)) in the calendar: \(picker.buttons.allElementsBoundByIndex.map(\.label))")
            return
        }
        cell.tap()
        XCTAssertTrue(picker.waitForNonExistence(timeout: 5), "picking a day did not close the calendar")
    }

    /// The calendar's button for the day `date` falls on in `zone`, as `WeightTests` finds it: one whose
    /// label holds the month and day as the phone writes them, or failing that its number alone.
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

    /// "YYYY-MM-DD" for the day `date` falls on in `calendar`'s zone, as `Days.localDay` writes it.
    private static func day(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }

    /// A day as the goal card writes it: the phone's abbreviated date, "May 1, 2027".
    private static func written(_ day: String) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        let calendar = Calendar(identifier: .gregorian)
        guard parts.count == 3, let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return day }
        return date.formatted(date: .abbreviated, time: .omitted)
    }
}

private extension XCUIElement {
    /// The cursor is in it.
    var holdsTheCursor: Bool { exists && (value(forKey: "hasKeyboardFocus") as? Bool) == true }
}
