import Foundation
import SnapLogCore
import Testing

// The calorie goal card in Settings (A9 of #31): the form as the account fills it (`planFormFrom`), the
// menus, the suggested goal weights, what Safari checks before the page sends anything, the bodies sent,
// the line under a goal day, and the server's answers (GoalAnswers). Every expected value from the page
// was printed on 2026-12-19 by Node 22.13.1 running `planFormFrom`, `suggestedGoalWeights`, the save's
// two bodies and the pace line cut out of public/app.js at commit b633982, on these cases; the refusals
// are WebKit's words, as in WeightTests.swift.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

private func json(_ body: GoalBody) throws -> String {
    switch body {
    case .fixed(let goal): try json(goal)
    case .plan(let plan): try json(plan)
    }
}

/// The account in GET /api/me for Sam (GoalAnswers), with these fields in place of its own; `nil` is null.
private func account(_ fields: [String: Any?]) throws -> User {
    let answer = try #require(try JSONSerialization.jsonObject(with: Data(ServerAnswers.goalSam.utf8)) as? [String: Any])
    var user = try #require(answer["user"] as? [String: Any])
    for (key, value) in fields {
        user[key] = value ?? NSNull()
    }
    return try JSONDecoder().decode(User.self, from: JSONSerialization.data(withJSONObject: user))
}

/// An account with the plan's fields as the page's cases had them.
private func planAccount(
    calorieGoal: Int = 2000, sex: String?, birthDate: String?, heightIn: Double?, activity: Double?, pacePct: Double?,
    goalWeightLb: Double?, goalDay: String?, planStartDay: String?
) throws -> User {
    try account([
        "calorie_goal": calorieGoal, "sex": sex, "birth_date": birthDate, "height_in": heightIn, "activity": activity,
        "pace_pct": pacePct, "goal_weight_lb": goalWeightLb, "goal_day": goalDay, "plan_start_day": planStartDay,
    ])
}

private let today = "2026-12-19"

private func form(_ user: User) -> GoalForm { GoalForm(user: user, today: today) }

/// A form on the plan, filled in as Pat's was: it passes every check.
private func patForm() throws -> GoalForm {
    var f = form(try decode(UserAnswer.self, ServerAnswers.goalPat).user)
    f.mode = .plan
    f.sex = "male"
    f.birthDate = "1990-05-01"
    f.feet = "5"
    f.inches = "10"
    f.goalWeight = "180"
    return f
}

// ---- the form as the account fills it

@Test func theFormIsFilledAsThePageFillsIt() throws {
    struct Row {
        let user: User
        let mode: GoalForm.Mode
        let calorieGoal, sex, birthDate, feet, inches: String
        let activity: Double
        let pace: GoalForm.Pace
        let goalWeight, goalDay, startDay: String
    }
    let rows: [Row] = [
        // A new account: the goal it began with, and the plan's defaults.
        Row(user: try decode(UserAnswer.self, ServerAnswers.goalSam).user, mode: .fixed, calorieGoal: "2000", sex: "", birthDate: "",
            feet: "", inches: "", activity: 1.375, pace: .percent(0.5), goalWeight: "", goalDay: "", startDay: today),
        Row(user: try decode(UserAnswer.self, ServerAnswers.goalPatPlan).user, mode: .plan, calorieGoal: "2000", sex: "male",
            birthDate: "1990-05-01", feet: "5", inches: "10", activity: 1.375, pace: .percent(0.5), goalWeight: "180", goalDay: "",
            startDay: "2026-12-19"),
        Row(user: try decode(UserAnswer.self, ServerAnswers.goalKimPlan).user, mode: .plan, calorieGoal: "2000", sex: "female",
            birthDate: "1985-03-14", feet: "5", inches: "5.5", activity: 1.55, pace: .percent(0.5), goalWeight: "150", goalDay: "",
            startDay: "2026-12-01"),
        // A goal day: the pace is "by a date", whatever the pace the server worked out.
        Row(user: try decode(UserAnswer.self, ServerAnswers.goalKimByDate).user, mode: .plan, calorieGoal: "2000", sex: "female",
            birthDate: "1985-03-14", feet: "5", inches: "5.5", activity: 1.55, pace: .byDate, goalWeight: "150",
            goalDay: "2027-06-01", startDay: "2026-12-01"),
        // The plan ended: a number again, the plan's answers kept, and today as the start of the next.
        Row(user: try decode(UserAnswer.self, ServerAnswers.goalKimPlanEnded).user, mode: .fixed, calorieGoal: "1900", sex: "female",
            birthDate: "1985-03-14", feet: "5", inches: "5.5", activity: 1.55, pace: .byDate, goalWeight: "150",
            goalDay: "2027-06-01", startDay: today),
        Row(user: try planAccount(sex: "female", birthDate: "1990-05-01", heightIn: 65.5, activity: 1.375, pacePct: 0.5, goalWeightLb: 140,
                                  goalDay: "2027-06-01", planStartDay: "2026-12-01"),
            mode: .plan, calorieGoal: "2000", sex: "female", birthDate: "1990-05-01", feet: "5", inches: "5.5", activity: 1.375,
            pace: .byDate, goalWeight: "140", goalDay: "2027-06-01", startDay: "2026-12-01"),
        // Six feet: 0 inches; a pace of 0 is "Hold my weight", not the default.
        Row(user: try planAccount(calorieGoal: 2500, sex: "male", birthDate: "1970-01-31", heightIn: 72, activity: 1.9, pacePct: 0,
                                  goalWeightLb: nil, goalDay: nil, planStartDay: "2026-01-05"),
            mode: .plan, calorieGoal: "2500", sex: "male", birthDate: "1970-01-31", feet: "6", inches: "0", activity: 1.9,
            pace: .percent(0), goalWeight: "", goalDay: "", startDay: "2026-01-05"),
        // The inches to a tenth (10.25 is 10.3), and an activity and a pace that are none of the menus'.
        Row(user: try planAccount(calorieGoal: 1500, sex: "female", birthDate: "1960-02-29", heightIn: 70.25, activity: 1.3, pacePct: 0.3,
                                  goalWeightLb: 160.4, goalDay: nil, planStartDay: "2026-12-10"),
            mode: .plan, calorieGoal: "1500", sex: "female", birthDate: "1960-02-29", feet: "5", inches: "10.3", activity: 1.3,
            pace: .percent(0.3), goalWeight: "160.4", goalDay: "", startDay: "2026-12-10"),
        // 71.96 in is 5 ft and 12 in, as the page writes it.
        Row(user: try planAccount(calorieGoal: 10000, sex: "male", birthDate: "1999-12-31", heightIn: 71.96, activity: 1.2, pacePct: 1,
                                  goalWeightLb: 1500, goalDay: nil, planStartDay: "2100-12-31"),
            mode: .plan, calorieGoal: "10000", sex: "male", birthDate: "1999-12-31", feet: "5", inches: "12", activity: 1.2,
            pace: .percent(1), goalWeight: "1500", goalDay: "", startDay: "2100-12-31"),
        Row(user: try planAccount(calorieGoal: 500, sex: "male", birthDate: "1900-01-01", heightIn: 95.99, activity: 1.725, pacePct: 0.75,
                                  goalWeightLb: 20, goalDay: nil, planStartDay: nil),
            mode: .fixed, calorieGoal: "500", sex: "male", birthDate: "1900-01-01", feet: "7", inches: "12", activity: 1.725,
            pace: .percent(0.75), goalWeight: "20", goalDay: "", startDay: today),
        // An empty start day is no plan, and stays empty (`??` keeps ""); an empty goal day is no date.
        Row(user: try planAccount(sex: nil, birthDate: nil, heightIn: 36, activity: nil, pacePct: 0.25, goalWeightLb: nil, goalDay: "",
                                  planStartDay: ""),
            mode: .fixed, calorieGoal: "2000", sex: "", birthDate: "", feet: "3", inches: "0", activity: 1.375, pace: .percent(0.25),
            goalWeight: "", goalDay: "", startDay: ""),
    ]
    for (i, row) in rows.enumerated() {
        let f = form(row.user)
        #expect(f.mode == row.mode, "row \(i)")
        #expect(f.calorieGoal == row.calorieGoal, "row \(i)")
        #expect(f.sex == row.sex, "row \(i)")
        #expect(f.birthDate == row.birthDate, "row \(i)")
        #expect(f.feet == row.feet, "row \(i)")
        #expect(f.inches == row.inches, "row \(i)")
        #expect(f.activity == row.activity, "row \(i)")
        #expect(f.pace == row.pace, "row \(i)")
        #expect(f.goalWeight == row.goalWeight, "row \(i)")
        #expect(f.goalDay == row.goalDay, "row \(i)")
        #expect(f.startDay == row.startDay, "row \(i)")
    }
}

@Test func setAGoalWeightOpensThePlan() throws {
    // `openGoalWeight`: the account's form on the plan, whatever it was on.
    let sam = try decode(UserAnswer.self, ServerAnswers.goalSam).user
    var expected = form(sam)
    expected.mode = .plan
    #expect(GoalForm.atGoalWeight(sam, today: today) == expected)
    let kim = try decode(UserAnswer.self, ServerAnswers.goalKimPlanEnded).user
    let opened = GoalForm.atGoalWeight(kim, today: today)
    #expect(opened.mode == .plan)
    #expect(opened.goalWeight == "150")
    #expect(opened.startDay == today)
}

// ---- the menus and the words

@Test func theMenusAreThePages() {
    #expect(GoalForm.Mode.allCases.map(\.words) == ["A number I choose", "Worked out from my weight"])
    #expect(GoalForm.sexes.map { $0.value } == ["", "male", "female"])
    #expect(GoalForm.sexes.map { $0.words } == ["Choose…", "Male", "Female"])
    // `ACTIVITY_LEVELS` and `PACES`, as printed.
    #expect(GoalForm.activityLevels.map { $0.value } == [1.2, 1.375, 1.55, 1.725, 1.9])
    #expect(GoalForm.activityLevels.map { $0.words } == [
        "Little or no exercise", "Light: 1 to 3 days a week", "Moderate: 3 to 5 days a week", "Hard: 6 or 7 days a week",
        "Very hard, or a physical job",
    ])
    #expect(GoalForm.paces.map { $0.value } == [.percent(0), .percent(0.25), .percent(0.5), .percent(0.75), .percent(1), .byDate])
    #expect(GoalForm.paces.map { $0.words } == [
        "Hold my weight", "Lose 0.25% a week (slow)", "Lose 0.5% a week", "Lose 0.75% a week", "Lose 1% a week (fast)",
        "Reach my goal weight by a date",
    ])
}

@Test func aMenuShowsItsFirstChoiceForAValueNotInIt() throws {
    // As a browser shows a `<select>` none of whose options is selected; what is held is still sent.
    var f = form(try planAccount(sex: "female", birthDate: "1960-02-29", heightIn: 70.25, activity: 1.3, pacePct: 0.3, goalWeightLb: nil,
                                 goalDay: nil, planStartDay: "2026-12-10"))
    #expect(f.shownActivity == 1.2)
    #expect(f.shownPace == .percent(0))
    guard case .send(.plan(let body)) = f.check(today: today) else {
        Issue.record("not sent: \(f.check(today: today))")
        return
    }
    #expect(body.activity == 1.3)
    #expect(body.pace == .percent(0.3))
    f.activity = 1.55
    f.pace = .byDate
    #expect(f.shownActivity == 1.55)
    #expect(f.shownPace == .byDate)
    f.sex = "other"
    #expect(f.shownSex == "")
    #expect(f.check(today: today) == .refused("Select an item in the list", .sex))
}

@Test func theGoalWeightIsOptionalOnlyWithAPace() throws {
    var f = form(try decode(UserAnswer.self, ServerAnswers.goalSam).user)
    #expect(f.goalWeightLabel == "Goal weight (lb, optional)")
    f.pace = .byDate
    #expect(f.goalWeightLabel == "Goal weight (lb)")
}

// ---- the suggested goal weights

@Test func suggestedGoalWeightsAreThePages() {
    let printed: [(Double, [Double])] = [
        (10, []), (35.9, []), (36, []),
        (47.4, [45, 47, 49]), (47.5, [46, 48, 50]), (48, [48, 51, 53]), (55, [88, 92, 96]), (60, [116, 121, 127]),
        (61.5, [124, 130, 136]), (64, [138, 145, 152]), (65.5, [146, 154, 161]), (67, [155, 162, 170]),
        (69.9, [171, 180, 188]), (70, [172, 180, 189]), (70.1, [172, 181, 189]), (70.5, [174, 183, 192]),
        (72, [183, 192, 201]), (72.3, [184, 194, 203]), (74.5, [197, 207, 216]), (78, [216, 227, 238]),
        (82, [239, 251, 263]), (84, [250, 262, 275]), (95.9, [317, 332, 348]), (96, [317, 333, 349]),
        (96.1, []), (.nan, []),
    ]
    for (height, weights) in printed {
        let male = GoalForm.suggestedGoalWeights(sex: "male", heightIn: height)
        #expect(male.map(\.lb) == weights, "\(height) in")
        #expect(male.map(\.fat) == (weights.isEmpty ? [] : [5, 10, 15]), "\(height) in")
        // None for a woman, whom the formula says nothing of, nor before a sex is chosen.
        #expect(GoalForm.suggestedGoalWeights(sex: "female", heightIn: height).isEmpty, "\(height) in")
        #expect(GoalForm.suggestedGoalWeights(sex: "", heightIn: height).isEmpty, "\(height) in")
    }
    let one = GoalForm.suggestedGoalWeights(sex: "male", heightIn: 70)[1]
    #expect(one.weightWords == "180 lb")
    #expect(one.fatWords == "10% body fat")
}

@Test func theSuggestionsFollowTheHeightAsTyped() throws {
    var f = try patForm()
    // `Number(f.feet) * 12 + Number(f.inches || 0)`, as printed: an empty field is 0.
    let printed: [(String, String, Double)] = [
        ("5", "10", 70), ("5", "", 60), ("", "10", 10), ("6", "0", 72), ("5", "10.5", 70.5), ("7", "11.9", 95.9), ("3", "0", 36),
        ("1e0", "70", 82),
    ]
    for (feet, inches, height) in printed {
        f.feet = feet
        f.inches = inches
        #expect(f.suggestions == GoalForm.suggestedGoalWeights(sex: "male", heightIn: height), "\(feet) ft \(inches) in")
    }
    // As the field's value: text that is no number is "", so 0; and the app's lone comma is a point.
    f.feet = "5"
    f.inches = "abc"
    #expect(f.suggestions == GoalForm.suggestedGoalWeights(sex: "male", heightIn: 60))
    f.inches = "10,5"
    #expect(f.suggestions == GoalForm.suggestedGoalWeights(sex: "male", heightIn: 70.5))
    f.inches = " 10. "
    #expect(f.suggestions.map(\.lb) == [172, 180, 189])
    f.sex = "female"
    #expect(f.suggestions.isEmpty)
}

@Test func aSuggestionFillsTheGoalWeight() throws {
    var f = try patForm()
    f.goalWeight = ""
    f.pick(GoalWeightSuggestion(fat: 10, lb: 180))
    #expect(f.goalWeight == "180")
}

// ---- what Safari checks, and the bodies

@Test func aNumberChosenIsCheckedAndSent() throws {
    var f = form(try decode(UserAnswer.self, ServerAnswers.goalSam).user)
    #expect(try f.check(today: today).sent() == #"{"calorie_goal":2000}"#)
    for (typed, sent) in [("1800", #"{"calorie_goal":1800}"#), ("1.8e3", #"{"calorie_goal":1800}"#), (" 500 ", #"{"calorie_goal":500}"#),
                          ("10000", #"{"calorie_goal":10000}"#)] {
        f.calorieGoal = typed
        #expect(try f.check(today: today).sent() == sent, "\(typed)")
    }
    let refused: [(String, GoalForm.Check)] = [
        ("", .missing(.calorieGoal)),
        ("450", .refused("Value must be greater than or equal to 500", .calorieGoal)),
        ("10001", .refused("Value must be less than or equal to 10000", .calorieGoal)),
        ("1800.5", .refused("Enter a valid value", .calorieGoal)),
        ("abc", .refused("Enter a number", .calorieGoal)),
    ]
    for (typed, check) in refused {
        f.calorieGoal = typed
        #expect(f.check(today: today) == check, "\(typed)")
    }
    // The plan's fields are not on the page with a number chosen, so not checked.
    f.calorieGoal = "1800"
    f.sex = ""
    f.feet = "abc"
    #expect(try f.check(today: today).sent() == #"{"calorie_goal":1800}"#)
}

@Test func aPlanIsSentAsThePageSendsIt() throws {
    var f = try patForm()
    #expect(try f.check(today: today).sent() ==
        #"{"activity":1.375,"birth_date":"1990-05-01","goal_weight_lb":180,"height_in":70,"pace_pct":0.5,"sex":"male","start_day":"2026-12-19"}"#)
    // No goal weight: null, not left out.
    f.goalWeight = ""
    #expect(try f.check(today: today).sent() ==
        #"{"activity":1.375,"birth_date":"1990-05-01","goal_weight_lb":null,"height_in":70,"pace_pct":0.5,"sex":"male","start_day":"2026-12-19"}"#)
    f.inches = "10.5"
    f.goalWeight = "183"
    #expect(try f.check(today: today).sent() ==
        #"{"activity":1.375,"birth_date":"1990-05-01","goal_weight_lb":183,"height_in":70.5,"pace_pct":0.5,"sex":"male","start_day":"2026-12-19"}"#)
    // A goal day the same as the start is its `min`, so sent; with a date, no pace.
    f.inches = "10"
    f.goalWeight = "180"
    f.pace = .byDate
    f.goalDay = "2026-12-19"
    #expect(try f.check(today: today).sent() ==
        #"{"activity":1.375,"birth_date":"1990-05-01","goal_day":"2026-12-19","goal_weight_lb":180,"height_in":70,"sex":"male","start_day":"2026-12-19"}"#)
}

@Test func plansFromTheAccountAndAsTypedAreSentAsPrinted() throws {
    // Kim's plan by a date, as the account fills the form.
    let byDate = form(try decode(UserAnswer.self, ServerAnswers.goalKimByDate).user)
    #expect(try byDate.check(today: today).sent() ==
        #"{"activity":1.55,"birth_date":"1985-03-14","goal_day":"2027-06-01","goal_weight_lb":150,"height_in":65.5,"sex":"female","start_day":"2026-12-01"}"#)
    // A pace chosen over the date: the goal day is not sent.
    var typed = byDate
    typed.feet = "6"
    typed.inches = "0.3"
    typed.pace = .percent(0.75)
    typed.goalWeight = ""
    #expect(try typed.check(today: today).sent() ==
        #"{"activity":1.55,"birth_date":"1985-03-14","goal_weight_lb":null,"height_in":72.3,"pace_pct":0.75,"sex":"female","start_day":"2026-12-01"}"#)
    // An activity and a pace the menus do not hold, as the account has them.
    let unlisted = form(try planAccount(calorieGoal: 1500, sex: "female", birthDate: "1960-02-29", heightIn: 70.25, activity: 1.3, pacePct: 0.3,
                                        goalWeightLb: 160.4, goalDay: nil, planStartDay: "2026-12-10"))
    #expect(try unlisted.check(today: today).sent() ==
        #"{"activity":1.3,"birth_date":"1960-02-29","goal_weight_lb":160.4,"height_in":70.3,"pace_pct":0.3,"sex":"female","start_day":"2026-12-10"}"#)
    var tenths = try patForm()
    tenths.inches = "10.1"
    tenths.activity = 1.2
    tenths.pace = .percent(0)
    tenths.goalWeight = "170.3"
    #expect(try tenths.check(today: today).sent() ==
        #"{"activity":1.2,"birth_date":"1990-05-01","goal_weight_lb":170.3,"height_in":70.1,"pace_pct":0,"sex":"male","start_day":"2026-12-19"}"#)
    // Every field at the end of its range.
    var tallest = try patForm()
    tallest.feet = "7"
    tallest.inches = "11.9"
    tallest.activity = 1.9
    tallest.pace = .percent(1)
    tallest.goalWeight = "1500"
    tallest.startDay = "2100-12-31"
    #expect(try tallest.check(today: today).sent() ==
        #"{"activity":1.9,"birth_date":"1990-05-01","goal_weight_lb":1500,"height_in":95.9,"pace_pct":1,"sex":"male","start_day":"2100-12-31"}"#)
    var shortest = try patForm()
    shortest.sex = "female"
    shortest.birthDate = "1900-01-01"
    shortest.feet = "3"
    shortest.inches = "0"
    shortest.activity = 1.725
    shortest.pace = .percent(0.25)
    shortest.goalWeight = "20"
    shortest.startDay = "2000-01-01"
    #expect(try shortest.check(today: today).sent() ==
        #"{"activity":1.725,"birth_date":"1900-01-01","goal_weight_lb":20,"height_in":36,"pace_pct":0.25,"sex":"female","start_day":"2000-01-01"}"#)
}

@Test func aPlanIsCheckedFieldByFieldInTheFormsOrder() throws {
    let base = try patForm()
    func check(_ change: (inout GoalForm) -> Void) -> GoalForm.Check {
        var f = base
        change(&f)
        return f.check(today: today)
    }
    #expect(check { $0.sex = "" } == .refused("Select an item in the list", .sex))
    #expect(check { $0.birthDate = "" } == .missing(.birthDate))
    #expect(check { $0.birthDate = "2026-12-20" } == .refused("Value must be less than or equal to 2026-12-19", .birthDate))
    #expect(check { $0.feet = "" } == .missing(.feet))
    #expect(check { $0.feet = "2" } == .refused("Value must be greater than or equal to 3", .feet))
    #expect(check { $0.feet = "8" } == .refused("Value must be less than or equal to 7", .feet))
    #expect(check { $0.feet = "5.5" } == .refused("Enter a valid value", .feet))
    #expect(check { $0.feet = "five" } == .refused("Enter a number", .feet))
    #expect(check { $0.inches = "" } == .missing(.inches))
    #expect(check { $0.inches = "12" } == .refused("Value must be less than or equal to 11.9", .inches))
    #expect(check { $0.inches = "-1" } == .refused("Value must be greater than or equal to 0", .inches))
    #expect(check { $0.inches = "10.25" } == .refused("Enter a valid value", .inches))
    #expect(check { $0.goalWeight = "19.9" } == .refused("Value must be greater than or equal to 20", .goalWeight))
    #expect(check { $0.goalWeight = "1500.1" } == .refused("Value must be less than or equal to 1500", .goalWeight))
    #expect(check { $0.goalWeight = "150.05" } == .refused("Enter a valid value", .goalWeight))
    #expect(check { $0.startDay = "" } == .missing(.startDay))
    // With a date: the day is required, from the plan's start; so is the goal weight.
    #expect(check { $0.pace = .byDate } == .missing(.goalDay))
    #expect(check { $0.pace = .byDate; $0.goalDay = "2026-12-18" } == .refused("Value must be greater than or equal to 2026-12-19", .goalDay))
    #expect(check { $0.pace = .byDate; $0.goalDay = "2027-06-01"; $0.goalWeight = "" } == .missing(.goalWeight))
    // With no start day the goal day has no `min`; the start is then the field missing.
    #expect(check { $0.pace = .byDate; $0.goalDay = "2001-01-01"; $0.startDay = "" } == .missing(.startDay))
    // The first field refused is the one said.
    #expect(check { $0.sex = ""; $0.feet = "" } == .refused("Select an item in the list", .sex))
    #expect(check { $0.feet = "8"; $0.inches = "" } == .refused("Value must be less than or equal to 7", .feet))
    #expect(check { $0.inches = "12"; $0.goalWeight = "1" } == .refused("Value must be less than or equal to 11.9", .inches))
    #expect(check { $0.pace = .byDate; $0.goalWeight = "1" } == .missing(.goalDay))
    // A birth date of today is its `max`; the server refuses a child in its own words.
    #expect(check { $0.birthDate = today }.isSent)
    // The number chosen is not on the page with the plan, so not checked.
    #expect(check { $0.calorieGoal = "abc" }.isSent)
}

// ---- the line under a goal day

@Test func theLineUnderAGoalDayIsThePages() throws {
    let saved = try planAccount(sex: "female", birthDate: "1985-03-14", heightIn: 65.5, activity: 1.55, pacePct: 0.4977752033086369,
                                goalWeightLb: 150, goalDay: "2027-06-01", planStartDay: "2026-12-01")
    var f = form(saved)
    #expect(f.paceLine(user: saved) == "That works out to losing 0.5% of your weight a week.")
    // The goal weight as typed, read as a number.
    f.goalWeight = "150.0"
    #expect(f.paceLine(user: saved) == "That works out to losing 0.5% of your weight a week.")
    let workedOut = "The pace is worked out when you save, from your weight when the plan starts. Above 1% a week, it says so."
    let changes: [(inout GoalForm) -> Void] = [
        { $0.goalWeight = "149" }, { $0.goalWeight = "" }, { $0.goalDay = "2027-06-02" }, { $0.startDay = "2026-12-02" },
    ]
    for change in changes {
        var changed = form(saved)
        change(&changed)
        #expect(changed.paceLine(user: saved) == workedOut)
    }
    // The plan ended: what the form holds is no saved plan.
    let ended = try planAccount(sex: "female", birthDate: "1985-03-14", heightIn: 65.5, activity: 1.55, pacePct: 0.4977752033086369,
                                goalWeightLb: 150, goalDay: "2027-06-01", planStartDay: nil)
    #expect(GoalForm.atGoalWeight(ended, today: today).paceLine(user: ended) == workedOut)
    // Worked out in either mode, as on the page, which draws it only with the plan.
    f = form(saved)
    f.mode = .fixed
    #expect(f.paceLine(user: saved) == "That works out to losing 0.5% of your weight a week.")
    // With a pace, no line.
    f.pace = .percent(0.5)
    #expect(f.paceLine(user: saved) == nil)
    // Above 1% a week the line says so; at 1%, and just under it, it does not.
    for (pace, words, warned) in [(1.0, "1", false), (1.000000001, "1", false), (1.01, "1.01", true), (3.456, "3.46", true)] {
        let user = try planAccount(sex: "female", birthDate: "1985-03-14", heightIn: 65.5, activity: 1.55, pacePct: pace, goalWeightLb: 150,
                                   goalDay: "2027-06-01", planStartDay: "2026-12-01")
        let line = "That works out to losing \(words)% of your weight a week."
        #expect(form(user).paceLine(user: user) == (warned ? "\(line) That is faster than usually advised." : line), "\(pace)")
    }
    // `round2`, as printed: half up, on the double as it is.
    for (pace, words) in [(1.0, "1"), (0.125, "0.13"), (0.285, "0.28"), (0.3333333333333333, "0.33")] {
        let user = try planAccount(sex: "female", birthDate: "1985-03-14", heightIn: 65.5, activity: 1.55, pacePct: pace, goalWeightLb: 150,
                                   goalDay: "2027-06-01", planStartDay: "2026-12-01")
        #expect(form(user).paceLine(user: user) == "That works out to losing \(words)% of your weight a week.", "\(pace)")
    }
}

// ---- the calendars

@Test func anEmptyDayOpensOnTodayWithinItsRange() throws {
    var f = try patForm()
    f.birthDate = ""
    f.goalDay = ""
    #expect(f.openingDay(.birthDate, today: today) == today)
    #expect(f.openingDay(.goalDay, today: today) == today)
    #expect(f.openingDay(.startDay, today: today) == today)
    #expect(f.firstGoalDay == "2026-12-19")
    // A plan that starts later: its goal day's calendar opens on the start.
    f.startDay = "2027-01-10"
    #expect(f.firstGoalDay == "2027-01-10")
    #expect(f.openingDay(.goalDay, today: today) == "2027-01-10")
    f.startDay = ""
    #expect(f.firstGoalDay == "2000-01-01")
    #expect(GoalForm.firstBirthDate == "1900-01-01")
    #expect(GoalForm.firstDay == "2000-01-01")
    #expect(GoalForm.lastDay == "2100-12-31")
}

@Test func anEmptyBirthDateStaysEmptyWhenItsWheelsOpenAndAnEmptyCalendarDayTakesItsOpeningDay() throws {
    var f = try patForm()
    f.birthDate = ""
    f.goalDay = ""
    f.startDay = ""
    // The wheels show today, and the field stays empty until one is turned: closed untouched, Save finds
    // it empty and opens them again, where today was sent before and refused by the server.
    f.opened(.birthDate, today: today)
    #expect(f.birthDate == "")
    #expect(f.shownDay(.birthDate, today: today) == today)
    if case .missing(let field) = f.check(today: today) {
        #expect(field == .birthDate)
    } else {
        Issue.record("an empty birth date was not missing: \(f.check(today: today))")
    }

    // A calendar's empty day takes the day it opens on, as a tap on that day would change nothing.
    f.opened(.startDay, today: today)
    #expect(f.startDay == today)
    f.opened(.goalDay, today: today)
    #expect(f.goalDay == today)
    #expect(f.shownDay(.goalDay, today: today) == today)

    // A day already there is kept, and shown.
    f.birthDate = "1990-05-01"
    f.startDay = "2027-01-10"
    f.opened(.birthDate, today: today)
    f.opened(.startDay, today: today)
    #expect(f.birthDate == "1990-05-01")
    #expect(f.startDay == "2027-01-10")
    #expect(f.shownDay(.birthDate, today: today) == "1990-05-01")
    #expect(f.shownDay(.startDay, today: today) == "2027-01-10")
}

// ---- the server's answers

@Test func theServersAnswersAreRead() throws {
    let sam = try decode(UserAnswer.self, ServerAnswers.goalSamFixed1800).user
    #expect(sam.calorieGoal == 1800)
    #expect(!GoalBody.endsAPlan(sam))
    let pat = try decode(UserAnswer.self, ServerAnswers.goalPatPlan).user
    #expect(pat.planStartDay == "2026-12-19")
    #expect(pat.goalWeightLb == 180)
    // A number saved while a plan is on: the plan is still on until DELETE /api/plan.
    let kimFixed = try decode(UserAnswer.self, ServerAnswers.goalKimFixed1900).user
    #expect(kimFixed.calorieGoal == 1900)
    #expect(GoalBody.endsAPlan(kimFixed))
    let ended = try decode(UserAnswer.self, ServerAnswers.goalKimPlanEnded).user
    #expect(ended.planStartDay == nil)
    #expect(!GoalBody.endsAPlan(ended))
    // The pace the server worked out for a date, said once the card starts again from its answer.
    let byDate = try decode(UserAnswer.self, ServerAnswers.goalKimByDate).user
    #expect(form(byDate).paceLine(user: byDate) == "That works out to losing 0.5% of your weight a week.")
    // The day's goal follows the account's: Today shows the new one once it asks for the day again.
    #expect(try decode(DayAnswer.self, ServerAnswers.goalDayBefore).calorieGoal == 2000)
    #expect(try decode(DayAnswer.self, ServerAnswers.goalDayAfter).calorieGoal == 1800)
}

@Test func theGoalCardsRefusalsAreTheServersWords() throws {
    for (body, words) in [
        (ServerAnswers.goalPlanChild, "The calculated goal is for adults (18 and over). Use a fixed goal instead."),
        (ServerAnswers.goalTooSoon, "That date needs 2.01% a week, and the fastest safe pace is 1%. The soonest date is 2027-03-02."),
        (ServerAnswers.goalNoWeighIn, "Log your weight on the Weight tab first, so the pace can be worked out."),
    ] {
        let read = APIError.from(status: 400, body: Data(body.utf8), retryAfter: nil)
        let error = try #require(read)
        #expect(APIError.message(for: error) == words)
    }
}

private extension GoalForm.Check {
    /// The body to be sent, as the server reads it; throws when nothing would be sent.
    func sent() throws -> String {
        guard case .send(let body) = self else { throw Unsent(check: self) }
        return try json(body)
    }

    var isSent: Bool {
        if case .send = self { return true }
        return false
    }
}

private struct Unsent: Error, CustomStringConvertible {
    let check: GoalForm.Check
    var description: String { "nothing is sent: \(check)" }
}
