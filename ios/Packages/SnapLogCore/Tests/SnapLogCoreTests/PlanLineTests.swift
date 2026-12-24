import Foundation
import SnapLogCore
import Testing

// Today's line about a calculated goal, on the server's answers in PlanLineAnswers.swift. The website has no
// unit tests for it: each line expected was printed by Node running `planLine` cut out of public/app.js on
// the same answer: `lines` at commit 52700b2, `paceLines` at commit ecf47d6, with the account's
// `pace_faster_than_advised` as the server's `paceAboveAdvised` gives it for that pace.

private func day(_ text: String) throws -> DayAnswer {
    try JSONDecoder().decode(DayAnswer.self, from: Data(text.utf8))
}

/// `toLocaleString()` in the US, for the numbers here.
private func grouped(_ n: Int) -> String {
    n < 1000 ? "\(n)" : "\(n / 1000)," + String(repeating: "0", count: 3 - "\(n % 1000)".count) + "\(n % 1000)"
}

private func line(_ answer: DayAnswer?, start: String? = "2026-12-01", pace: Double? = 0.5) -> String? {
    PlanLine.text(day: answer, planStartDay: start, pacePct: pace, number: grouped)
}

private let lines: [(answer: String, pace: Double, line: String)] = [
    (ServerAnswers.planOnPace, 0.5, "You burn about 2,291 a day at 178.2 lb; 446 under that loses 0.5% a week."),
    (ServerAnswers.planOver, 0.5, "You burn about 2,296 a day at 178.9 lb; 447 under that loses 0.5% a week. You are 1.2 lb over your goal weight for today, so 224 more is cut to catch up."),
    (ServerAnswers.planUnder, 0.5, "You burn about 2,281 a day at 176.8 lb; 442 under that loses 0.5% a week. You are 0.9 lb under your goal weight for today, so 221 is added back."),
    (ServerAnswers.planReached, 0.5, "You burn about 2,090 a day at 149.6 lb. You are at your goal weight, so the goal is to hold it."),
    (ServerAnswers.planHold, 0, "You burn about 2,283 a day at 177 lb. The goal is to hold your weight."),
    (ServerAnswers.planFloored, 0.5, "You burn about 1,398 a day at 128.4 lb; 321 under that loses 0.5% a week. The goal is held at the 1,200 minimum."),
    (ServerAnswers.planFlooredOver, 0.5, "You burn about 1,412 a day at 131 lb; 328 under that loses 0.5% a week. You are 2.4 lb over your goal weight for today, so 164 more is cut to catch up. The goal is held at the 1,200 minimum."),
    (ServerAnswers.planByDate, 0.7094145618846692, "You burn about 2,281 a day at 176.8 lb; 627 under that loses 0.71% a week. You are 0.2 lb over your goal weight for today, so 50 more is cut to catch up."),
]

@Test func eachStateOfACalculatedGoalIsSaidAsThePageSaysIt() throws {
    for row in lines {
        #expect(line(try day(row.answer), pace: row.pace) == row.line)
    }
}

/// The warning beside a pace above 1% a week. The pace is the account's, set beside an answer's plan.
private let paceLines: [(answer: String, pace: Double?, line: String)] = [
    (ServerAnswers.planOnPace, 1, "You burn about 2,291 a day at 178.2 lb; 446 under that loses 1% a week."),
    (ServerAnswers.planOnPace, 1.000000001, "You burn about 2,291 a day at 178.2 lb; 446 under that loses 1% a week."),
    (ServerAnswers.planOnPace, 1.01, "You burn about 2,291 a day at 178.2 lb; 446 under that loses 1.01% a week. That is faster than usually advised."),
    (ServerAnswers.planOver, 2.0127, "You burn about 2,296 a day at 178.9 lb; 447 under that loses 2.01% a week. That is faster than usually advised. You are 1.2 lb over your goal weight for today, so 224 more is cut to catch up."),
    (ServerAnswers.planUnder, 1.5, "You burn about 2,281 a day at 176.8 lb; 442 under that loses 1.5% a week. That is faster than usually advised. You are 0.9 lb under your goal weight for today, so 221 is added back."),
    (ServerAnswers.planFloored, 3.456, "You burn about 1,398 a day at 128.4 lb; 321 under that loses 3.46% a week. That is faster than usually advised. The goal is held at the 1,200 minimum."),
    (ServerAnswers.planReached, 2, "You burn about 2,090 a day at 149.6 lb. You are at your goal weight, so the goal is to hold it."),
    (ServerAnswers.planHold, 2, "You burn about 2,283 a day at 177 lb. The goal is to hold your weight."),
    (ServerAnswers.planOnPace, nil, "You burn about 2,291 a day at 178.2 lb; 446 under that loses 0% a week."),
]

@Test func aPaceAboveOnePercentAWeekIsSaidWithTheWarningAsThePageSaysIt() throws {
    for row in paceLines {
        #expect(line(try day(row.answer), pace: row.pace) == row.line, "\(row.pace ?? -1)")
    }
}

@Test func aPlanWithNoWeightAsksForOne() throws {
    let answer = try day(ServerAnswers.planNeedsWeight)
    #expect(answer.plan == nil)
    #expect(line(answer) == "Log a weight to get your calculated goal. Until then this is your fixed goal.")
}

@Test func withNoPlanOrNoAnswerYetThereIsNoLine() throws {
    #expect(line(try day(ServerAnswers.planNeedsWeight), start: nil) == nil)
    #expect(line(nil) == nil)
}

// The day and the account it is drawn beside (`DayHeld`), as the page forgets its day on a save.

private func user(_ text: String) throws -> User {
    try JSONDecoder().decode(UserAnswer.self, from: Data(text.utf8)).user
}

@Test func aDayIsShownOnlyWithTheGoalsItWasAskedWith() throws {
    let plan = try user(ServerAnswers.goalKimPlan)
    let held = DayHeld(try day(ServerAnswers.planNeedsWeight), askedWith: DayGoals(plan))
    #expect(held.answer(for: DayGoals(plan))?.calorieGoal == 2000)
    // Another pace, another fixed goal, the plan ended, the plan put on: each is worked into the day.
    #expect(held.answer(for: DayGoals(try user(ServerAnswers.goalKimByDate))) == nil)
    #expect(held.answer(for: DayGoals(try user(ServerAnswers.goalKimPlanEnded))) == nil)
    #expect(DayGoals(try user(ServerAnswers.goalKimFixed1900)) != DayGoals(try user(ServerAnswers.goalKimPlanEnded)))
    #expect(DayGoals(try user(ServerAnswers.goalPat)) != DayGoals(try user(ServerAnswers.goalPatPlan)))
    #expect(DayGoals(try user(ServerAnswers.goalSam)) != DayGoals(try user(ServerAnswers.goalSamFixed1800)))
    #expect(DayGoals(try user(ServerAnswers.settingsProteinNone)) != DayGoals(try user(ServerAnswers.settingsProtein120)))
    // The birth year is in the arithmetic of a calculated goal.
    let older = ServerAnswers.goalKimPlan.replacingOccurrences(of: #""birth_year":1985"#, with: #""birth_year":1975"#)
    #expect(older != ServerAnswers.goalKimPlan)
    #expect(held.answer(for: DayGoals(try user(older))) == nil)
    #expect(held.answer(for: nil) == nil)
}

@Test func aChangeThatIsNotToTheGoalsKeepsTheDay() throws {
    // An AI use, the message closed: the day is as it was, and stays shown.
    #expect(DayGoals(try user(ServerAnswers.meMonthly)) == DayGoals(try user(ServerAnswers.meMonthlyAfter)))
    #expect(DayGoals(try user(ServerAnswers.noticeShown)) == DayGoals(try user(ServerAnswers.noticeClosed)))
}

@Test func theMessageToASeatHolderIsGoneOnceItIsClosed() throws {
    let shown = try JSONDecoder().decode(UserAnswer.self, from: Data(ServerAnswers.noticeShown.utf8)).user
    #expect(shown.ai?.notice?.text == "Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you 10 AI uses a day, free. You keep it for as long as you save a meal or a weight at least once every 30 days. After 30 days with neither, the seat ends and you have 3 free AI uses a month. You keep everything you have logged. Settings shows the date.")
    let closed = try JSONDecoder().decode(UserAnswer.self, from: Data(ServerAnswers.noticeClosed.utf8)).user
    #expect(closed.ai != nil)
    #expect(closed.ai?.notice == nil)
}
