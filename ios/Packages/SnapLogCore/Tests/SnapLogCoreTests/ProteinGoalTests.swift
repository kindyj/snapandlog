import Foundation
import SnapLogCore
import Testing

// Settings' protein goal card (`proteinCard` in public/app.js): the card started from the account, its
// words, Safari's check of the number field then the page's own, the body as the server spells it, and
// the server's answers read (SettingsAnswers). The page's lines were read from Node 22 on 2026-12-19.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

/// Sam's account (SettingsAnswers), with these fields in place of its own; `nil` is null.
private func account(_ fields: [String: Any?]) throws -> User {
    let answer = try #require(try JSONSerialization.jsonObject(with: Data(ServerAnswers.settingsSam.utf8)) as? [String: Any])
    var user = try #require(answer["user"] as? [String: Any])
    for (key, value) in fields {
        user[key] = value ?? NSNull()
    }
    return try JSONDecoder().decode(User.self, from: JSONSerialization.data(withJSONObject: user))
}

/// What `toLocaleString()` writes in English for the numbers here.
private func english(_ n: Int) -> String {
    n >= 1000 ? "\(n / 1000),\(String(format: "%03d", n % 1000))" : String(n)
}

private func form(_ value: String) throws -> ProteinGoalForm {
    var form = ProteinGoalForm(user: try account([:]))
    form.value = value
    return form
}

@Test func theProteinCardStartsFromTheAccountWithNoGoalAndNoGoalWeight() throws {
    let sam = try decode(UserAnswer.self, ServerAnswers.settingsSam).user
    #expect(ProteinGoalForm(user: sam).value == "")
    #expect(ProteinGoalForm.fallback(sam) == nil)
    #expect(ProteinGoalForm.placeholder(sam) == "None")
    #expect(ProteinGoalForm.line(sam, english) == "You have no protein goal yet. Type a number, or set a goal weight above (choose \"Worked out from my weight\") and it will be 1 g per pound of it.")
}

@Test func theProteinCardsDefaultIsTheGoalWeightRoundedAsMathRoundRoundsIt() throws {
    // [goal weight, placeholder, line], as the page wrote each.
    let cases: [(Double, String, String)] = [
        (150, "150", "Left empty, it is 150 g: 1 g of protein per pound of your goal weight (150 lb). It follows your goal weight when you change it."),
        (180.5, "181", "Left empty, it is 181 g: 1 g of protein per pound of your goal weight (180.5 lb). It follows your goal weight when you change it."),
        (172.5, "173", "Left empty, it is 173 g: 1 g of protein per pound of your goal weight (172.5 lb). It follows your goal weight when you change it."),
        (20.4, "20", "Left empty, it is 20 g: 1 g of protein per pound of your goal weight (20.4 lb). It follows your goal weight when you change it."),
        (199.5, "200", "Left empty, it is 200 g: 1 g of protein per pound of your goal weight (199.5 lb). It follows your goal weight when you change it."),
        (1500, "1500", "Left empty, it is 1,500 g: 1 g of protein per pound of your goal weight (1500 lb). It follows your goal weight when you change it."),
    ]
    for (goalWeight, placeholder, line) in cases {
        let user = try account(["goal_weight_lb": goalWeight])
        #expect(ProteinGoalForm(user: user).value == "", "no goal of its own: the field starts empty")
        #expect(ProteinGoalForm.placeholder(user) == placeholder)
        #expect(ProteinGoalForm.line(user, english) == line)
    }
    // The account's own goal fills the field; the default is still said under it.
    let own = try account(["goal_weight_lb": 150, "protein_goal_g": 120])
    #expect(ProteinGoalForm(user: own).value == "120")
    #expect(ProteinGoalForm.placeholder(own) == "150")
}

@Test func theProteinGoalIsCheckedAsSafariChecksTheFieldThenAsThePageDoes() throws {
    let tooSmall = "Value must be greater than or equal to 10"
    let tooBig = "Value must be less than or equal to 2000"
    let cases: [(String, ProteinGoalForm.Check)] = [
        // Empty, or white space only: the default, sent as null.
        ("", .send(ProteinGoalBody(proteinGoalG: nil))),
        ("  ", .send(ProteinGoalBody(proteinGoalG: nil))),
        ("120", .send(ProteinGoalBody(proteinGoalG: 120))),
        (" 150 ", .send(ProteinGoalBody(proteinGoalG: 150))),
        ("10", .send(ProteinGoalBody(proteinGoalG: 10))),
        ("2000", .send(ProteinGoalBody(proteinGoalG: 2000))),
        ("1e2", .send(ProteinGoalBody(proteinGoalG: 100))),
        ("120.0", .send(ProteinGoalBody(proteinGoalG: 120))),
        // Safari's words, and nothing sent.
        ("5", .refused(tooSmall)),
        ("9.5", .refused(tooSmall)),
        ("2001", .refused(tooBig)),
        ("12.5", .refused(NumberField.offStep)),
        ("abc", .refused(NumberField.notANumber)),
        // Inside Safari's allowance for the step (a step over 2^24), so the page's own check refuses it.
        ("10.00000001", .refused(ProteinGoalForm.notAWholeNumber)),
    ]
    for (typed, expected) in cases {
        #expect(try form(typed).check() == expected, "\(typed)")
    }
}

@Test func theProteinGoalsBodyHasTheKeyAsTheServerSpellsItAndNullForTheDefault() throws {
    #expect(try json(ProteinGoalBody(proteinGoalG: 120)) == #"{"protein_goal_g":120}"#)
    #expect(try json(ProteinGoalBody(proteinGoalG: nil)) == #"{"protein_goal_g":null}"#)
}

@Test func theProteinGoalsAnswersAreReadAndTheCardStartsAgainFromThem() throws {
    let saved = try decode(UserAnswer.self, ServerAnswers.settingsProtein120).user
    #expect(saved.proteinGoalG == 120)
    #expect(ProteinGoalForm(user: saved).value == "120")
    let cleared = try decode(UserAnswer.self, ServerAnswers.settingsProteinNone).user
    #expect(cleared.proteinGoalG == nil)
    #expect(ProteinGoalForm(user: cleared).value == "")

    // Today's protein line comes from the day's answer.
    let day = try decode(DayAnswer.self, ServerAnswers.settingsDayProtein120)
    #expect(day.proteinGoalG == 120)
    #expect(day.proteinGoalOwn)
    let line = try #require(DaySummary(meals: day.meals, goal: day.calorieGoal).proteinLine(goal: day.proteinGoalG))
    #expect(line.goal == 120)
    #expect(line.leftOrOver == 120)
    #expect(!line.isOver)

    // The app never sends a number out of range; the server's words for one are shown as any refusal is.
    let refused = try #require(APIError.from(status: 400, body: Data(ServerAnswers.settingsProteinTooSmall.utf8), retryAfter: nil))
    #expect(refused.message == "protein_goal_g: Too small: expected number to be >=10")
}
