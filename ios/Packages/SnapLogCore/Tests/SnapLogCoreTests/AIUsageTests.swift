import Foundation
import SnapLogCore
import Testing

// Settings' AI card (`viewSettings` in public/app.js): GET /api/usage read (SettingsAnswers), the lines
// the page writes from it, and the free AI program's lines for an account in it. The page's lines were
// read from Node 22 on 2026-12-19.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

private func time(_ iso: String) throws -> Date {
    try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)
}

/// Stands in for the phone's own way of writing a time, and says which time it was given.
private func written(_ date: Date) -> String {
    "<\(date.timeIntervalSince1970)>"
}

@Test func theUsageAnswerIsRead() throws {
    #expect(try decode(AIUsage.self, ServerAnswers.settingsUsageNone) == AIUsage(month: "2026-12", estimates: 0, costUsd: 0, unpriced: 0))
    #expect(try decode(AIUsage.self, ServerAnswers.settingsUsageThree) == AIUsage(month: "2026-12", estimates: 3, costUsd: 0.05399999999999999, unpriced: 0))
    #expect(try decode(AIUsage.self, ServerAnswers.settingsUsageUnpriced) == AIUsage(month: "2026-12", estimates: 4, costUsd: 0.05399999999999999, unpriced: 1))
}

@Test func theUsageLinesAreThePagesToTheCent() throws {
    // [estimates, cost, unpriced, the line, the small line], as the page wrote each.
    let cases: [(Int, Double, Int, String, String?)] = [
        (0, 0, 0, "None yet.", nil),
        (1, 0.018, 0, "1 estimate, about $0.02 ($0.018 each on average)", nil),
        (3, 0.05399999999999999, 0, "3 estimates, about $0.05 ($0.018 each on average)", nil),
        (4, 0.05399999999999999, 1, "4 estimates, about $0.05 ($0.013 each on average)", "1 of them used a model with no known price and are not in the total."),
        (2, 0.0125, 0, "2 estimates, about $0.01 ($0.006 each on average)", nil),
        (7, 1.005, 2, "7 estimates, about $1.00 ($0.144 each on average)", "2 of them used a model with no known price and are not in the total."),
        (1, 0, 1, "1 estimate, about $0.00 ($0.000 each on average)", "1 of them used a model with no known price and are not in the total."),
        (1234, 22.2121, 0, "1234 estimates, about $22.21 ($0.018 each on average)", nil),
    ]
    for (estimates, cost, unpriced, line, small) in cases {
        let usage = AIUsage(month: "2026-12", estimates: estimates, costUsd: cost, unpriced: unpriced)
        #expect(AIUsageCard.estimates(usage) == line)
        #expect(AIUsageCard.unpriced(usage) == small)
    }
}

@Test func aSeatHoldersCardSaysWhatIsLeftAndUntilWhenTheSeatIsKept() throws {
    let ai = try #require(try decode(UserAnswer.self, ServerAnswers.settingsAriSeat).user.ai)
    #expect(ai.heading == "AI uses today")
    #expect(AIUsageCard.allowance(ai, when: written) == "7 of 10 AI uses left today.")
    let note = try #require(ai.note)
    #expect(AIUsageCard.note(note, when: written) == "You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by \(written(try time("2027-01-18T20:46:30.000Z"))) to keep it.")

    // None left: when more come, in the phone's time.
    let out = try #require(try decode(UserAnswer.self, ServerAnswers.settingsAriOut).user.ai)
    #expect(out.isOut)
    #expect(AIUsageCard.allowance(out, when: written) == "You have used all 10 of today's AI uses. More come on \(written(try time("2026-12-20T00:00:00.000Z"))).")
}

@Test func aMonthAccountsCardSaysWhatIsLeftWithNoNoteAndAnAccountOutsideTheProgramSaysNothingOfIt() throws {
    let ai = try #require(try decode(UserAnswer.self, ServerAnswers.settingsLeeMonth).user.ai)
    #expect(ai.heading == "Free AI uses this month")
    #expect(AIUsageCard.allowance(ai, when: written) == "3 of 3 free AI uses left this month.")
    #expect(ai.note == nil)
    #expect(try decode(UserAnswer.self, ServerAnswers.settingsSam).user.ai == nil)
}

@Test func aNotesFirstDateIsReplacedAndATimeThatCannotBeReadIsPutInAsSent() throws {
    let two = try decode(AIAllowance.Note.self, #"{"text":"By {date}, or {date}.","at":"2027-01-18T20:46:30.000Z"}"#)
    #expect(AIUsageCard.note(two, when: written) == "By \(written(try time("2027-01-18T20:46:30.000Z"))), or {date}.")
    let unreadable = try decode(AIAllowance.Note.self, #"{"text":"By {date}.","at":"soon"}"#)
    #expect(AIUsageCard.note(unreadable, when: written) == "By soon.")
    let none = try decode(AIAllowance.Note.self, #"{"text":"Nothing to fill in.","at":"2027-01-18T20:46:30.000Z"}"#)
    #expect(AIUsageCard.note(none, when: written) == "Nothing to fill in.")
}
