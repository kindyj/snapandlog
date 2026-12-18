import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// The Weight screen: the log read as the server sends it (WeightAnswers.swift), the top row's checks
// (`logRow` and `badLogDay` in public/app.js, and the checks Safari makes on its weight field), the chart
// (`weightChart`) and the weigh-in log (`weighInLog`). The website has no unit tests for these. The
// chart's and `badLogDay`'s rows were read from Node 22 running the page's own functions cut out of
// public/app.js, with TZ set to the row's zone. The weight field's rows follow WebKit's source, read at
// its main on 2026-12-09 (WeighInRow.check names the files); Safari itself was not run.

private func weights(_ text: String) throws -> WeightsAnswer {
    try JSONDecoder().decode(WeightsAnswer.self, from: Data(text.utf8))
}

// ---- the log as the server sends it

@Test func noWeighInsIsReadAsTheServerSendsIt() throws {
    let none = try weights(ServerAnswers.weightsNone)
    #expect(none.weights.isEmpty)
    #expect(none.weighIns == 0)
    #expect(none.summary == nil)
}

@Test func severalWeighInsAreReadNewestFirstWithTheirAveragesAndTheGoalLine() throws {
    let several = try weights(ServerAnswers.weightsSeveral)
    #expect(several.weighIns == 12)
    #expect(several.weights.count == 12)
    #expect(several.weights.first == WeighIn(day: "2026-12-08", weightLb: 185.3, avgLb: 185.6, goalLb: 186.7))
    #expect(several.weights.last == WeighIn(day: "2026-11-25", weightLb: 188.4, avgLb: 188.4, goalLb: 188.4))
    #expect(several.summary == WeightSummary(day: "2026-12-09", avgLb: 185.5, goalLb: 186.5, startLb: 188.4, lostLb: 2.9, days: 14))

    let one = try weights(ServerAnswers.weightsOne)
    #expect(one.weights == [WeighIn(day: "2026-12-08", weightLb: 142.5, avgLb: 142.5, goalLb: nil)])
    #expect(one.summary == WeightSummary(day: "2026-12-09", avgLb: 142.5, goalLb: nil))
    #expect(try weights(ServerAnswers.weightsAfterSave).weighIns == 13)
}

/// `log.weigh_ins ?? log.weights.length`: a server from before the count says how many it sent.
@Test func withNoCountTheCountIsTheWeighInsSent() throws {
    let withoutCount = ServerAnswers.weightsSeveral.replacingOccurrences(of: #""weigh_ins":12,"#, with: "")
    #expect(withoutCount != ServerAnswers.weightsSeveral)
    #expect(try weights(withoutCount).weighIns == 12)
}

@Test func aWeighInIsSentAsTheWeightAlone() throws {
    let request = try APIRequest.put("/api/weights/2026-12-09", json: WeighInBody(weightLb: 181.6))
    #expect(request.method == "PUT")
    #expect(String(decoding: try #require(request.body), as: UTF8.self) == #"{"weight_lb":181.6}"#)
    #expect(String(decoding: try #require(try APIRequest.put("/api/weights/2026-12-09", json: WeighInBody(weightLb: 200)).body), as: UTF8.self) == #"{"weight_lb":200}"#)
}

/// A refusal is said in the server's words, as any is (`APIError.from`).
@Test func aRefusedWeighInIsSaidInTheServersWords() throws {
    let full = try #require(APIError.from(status: 429, body: Data(ServerAnswers.weightLogFull.utf8), retryAfter: nil))
    #expect(full.message == "Your weight log holds 10,000 weigh-ins, the most it can. Delete an old one to add a day.")
    let storage = try #require(APIError.from(status: 507, body: Data(ServerAnswers.weighInStorageFull.utf8), retryAfter: nil))
    #expect(storage.kind == .storageFull)
    #expect(storage.message.hasPrefix("Snap and Log has run out of storage space"))
}

// ---- the weight as typed

/// `[typed, what Save does]`, in WebKit's order: not a number, nothing typed, below 20, above 1500, off
/// the step of 0.1 from 20. Each row above the last line is what Safari's check makes of the page's field
/// holding that text, read from WebKit's source (`WeighInRow.check` names the files). A Safari with
/// WebKit's commit 6c84234e57 (2025-08-13) also filters keys as they are typed, dropping a comma, a space,
/// a letter other than "e" and a second point, among others, so some of these texts cannot be typed on the
/// website; the app checks what its field holds. Under the last line, the app differs on purpose.
private let checkCases: [(typed: String, check: WeighInRow.Check)] = [
    ("181.6", .send(181.6)),
    ("185", .send(185)),
    ("20", .send(20)),
    ("1500", .send(1500)),
    ("150.10", .send(150.1)),
    ("0150.1", .send(150.1)),
    ("1.5e2", .send(150)),
    (".2e3", .send(200)),
    // `convertFromLocalizedNumber` trims, drops a leading "+" and a point at the end.
    ("  181.6 ", .send(181.6)),
    ("\t181.6\n", .send(181.6)),
    ("+150", .send(150)),
    ("150.", .send(150)),
    (" +150. ", .send(150)),
    ("+.5", .refused("Value must be greater than or equal to 20")),
    ("-150.", .refused("Value must be greater than or equal to 20")),
    // But not with an exponent, which WebKit leaves as typed.
    ("+1e2", .refused("Enter a number")),
    (" 1e2", .refused("Enter a number")),
    ("abc", .refused("Enter a number")),
    ("1.2.3", .refused("Enter a number")),
    ("150..", .refused("Enter a number")),
    ("+", .refused("Enter a number")),
    ("+.", .refused("Enter a number")),
    (".", .refused("Enter a number")),
    ("--150", .refused("Enter a number")),
    ("1 50", .refused("Enter a number")),
    ("\u{A0}150", .refused("Enter a number")),
    ("0x96", .refused("Enter a number")),
    ("Infinity", .refused("Enter a number")),
    ("1e999", .refused("Enter a number")),
    ("150e", .refused("Enter a number")),
    ("-", .refused("Enter a number")),
    ("19.9",.refused("Value must be greater than or equal to 20")),
    ("-150", .refused("Value must be greater than or equal to 20")),
    ("0", .refused("Value must be greater than or equal to 20")),
    ("19.95", .refused("Value must be greater than or equal to 20")),
    ("1500.1", .refused("Value must be less than or equal to 1500")),
    ("15000", .refused("Value must be less than or equal to 1500")),
    ("150.05", .refused("Enter a valid value")),
    ("20.01", .refused("Enter a valid value")),
    ("1499.99", .refused("Enter a valid value")),
    // Within WebKit's allowance of a step over 2^24 (about 6e-9) of a whole number of steps.
    ("150.1000000001", .send(150.1000000001)),
    ("150.100001", .refused("Enter a valid value")),
    // ---- where the app differs from Safari on purpose
    // Nothing typed: Safari says "Fill out this field"; the app puts the cursor in the field.
    ("", .empty),
    ("   ", .empty),
    // A lone comma is the decimal point, as in every number the app reads. A Safari with 6c84234e57
    // drops a comma as it is typed, so there "181,6" is 1816, too big, and "1,500" is 1500, which is sent;
    // a WebKit without it keeps the comma, and says "Enter a number" (`WeighInRow.check` says more).
    ("181,6", .send(181.6)),
    ("+181,6 ", .send(181.6)),
    // So "1,500" is 1.5, below 20: one who writes thousands with a comma is told, not saved at 1.5 lb.
    ("1,500", .refused("Value must be greater than or equal to 20")),
    // Two commas, or a comma and a point, are no number, as in a WebKit without the commit; with it the
    // commas are dropped as they are typed, so "1,234.5" is 1234.5, too big, and "1,5,0" is 150, sent.
    ("1,234.5", .refused("Enter a number")),
    ("1,5,0", .refused("Enter a number")),
]

@Test func theWeightAsTypedIsCheckedAsTheWebsitesFieldIs() {
    for (i, row) in checkCases.enumerated() {
        #expect(WeighInRow.check(row.typed) == row.check, "row \(i): \(row.typed)")
    }
}

/// What Change puts in the field reads back as the weight it came from.
@Test func aWeighInChangedIsTypedAsThePageWritesIt() {
    #expect(WeighInRow.typed(185.3) == "185.3")
    #expect(WeighInRow.typed(200) == "200")
    #expect(WeighInRow.check(WeighInRow.typed(185.3)) == .send(185.3))
}

// ---- the day

/// `[day, today, badLogDay(day, today)]`, from Node.
private let badDayCases: [(day: String, today: String, said: String?)] = [
    ("2026-12-09", "2026-12-09", nil),
    ("2026-12-10", "2026-12-09", "That day has not come yet. Pick today or a day before it."),
    ("2000-01-01", "2026-12-09", nil),
    ("1999-12-31", "2026-12-09", "Pick a day from Jan 1, 2000 on."),
    ("9999-99-99", "2026-12-09", "That day has not come yet. Pick today or a day before it."),
    ("2026-13-45", "2026-12-09", "That day has not come yet. Pick today or a day before it."),
    ("1999-99-99", "2026-12-09", "Pick a day from Jan 1, 2000 on."),
    ("2026-12-08", "2026-12-09", nil),
]

@Test func aDayTheServerWouldNotTakeIsSaidInThePagesWords() {
    for (i, row) in badDayCases.enumerated() {
        #expect(WeighInRow.badDay(row.day, today: row.today) == row.said, "row \(i)")
    }
}

/// `pickedDay`: the year of today names the day as `dayLabel` does; another year writes the date with it.
@Test func theRowNamesTheDayAsThePageDoes() {
    #expect(WeighInRow.dayWord("2026-12-09", today: "2026-12-09") == .named("Today"))
    #expect(WeighInRow.dayWord("2026-12-08", today: "2026-12-09") == .named("Yesterday"))
    #expect(WeighInRow.dayWord("2026-12-02", today: "2026-12-09") == .date(withYear: false))
    #expect(WeighInRow.dayWord("2025-11-30", today: "2026-12-09") == .date(withYear: true))
    // The day before New Year's Day is in another year, so it is a date, not "Yesterday", as on the page.
    #expect(WeighInRow.dayWord("2025-12-31", today: "2026-01-01") == .date(withYear: true))
}

// ---- the chart

/// What the page draws for an answer: each line's class and `points` attribute (each x,y written with
/// `toFixed(1)`), the `aria-label`, and the two words under it. From Node 22 running `weightChart`.
private struct DrawnChart {
    let lines: [(kind: String, points: String)]
    let spoken: String
    let low: String
    let high: String
}

private let severalDrawn = DrawnChart(
    lines: [
        ("raw", "8.0,8.0 28.3,22.4 48.6,13.8 89.1,45.6 109.4,54.2 129.7,39.8 150.0,71.6 190.6,80.2 210.9,65.8 231.1,103.3 251.4,112.0 271.7,97.6"),
        ("avg", "8.0,8.0 28.3,13.8 48.6,13.8 89.1,22.4 109.4,28.2 129.7,31.1 150.0,39.8 190.6,57.1 210.9,60.0 231.1,68.7 251.4,80.2 271.7,88.9"),
        ("goal", "8.0,8.0 28.3,10.9 48.6,16.7 89.1,22.4 109.4,28.2 129.7,31.1 150.0,34.0 190.6,42.7 210.9,45.6 231.1,51.3 251.4,54.2 271.7,57.1 292.0,62.9"),
    ],
    spoken: "Weight from 184.8 to 188.4 pounds over 12 entries", low: "Low 184.8 lb", high: "High 188.4 lb"
)

private let afterSaveDrawn = DrawnChart(
    lines: [
        ("raw", "8.0,8.0 28.3,15.6 48.6,11.1 89.1,27.9 109.4,32.5 129.7,24.8 150.0,41.6 190.6,46.2 210.9,38.6 231.1,58.5 251.4,63.1 271.7,55.4 292.0,112.0"),
        ("avg", "8.0,8.0 28.3,11.1 48.6,11.1 89.1,15.6 109.4,18.7 129.7,20.2 150.0,24.8 190.6,34.0 210.9,35.5 231.1,40.1 251.4,46.2 271.7,50.8 292.0,61.5"),
        ("goal", "8.0,8.0 28.3,9.5 48.6,12.6 89.1,15.6 109.4,18.7 129.7,20.2 150.0,21.8 190.6,26.4 210.9,27.9 231.1,30.9 251.4,32.5 271.7,34.0 292.0,37.1"),
    ],
    spoken: "Weight from 181.6 to 188.4 pounds over 13 entries", low: "Low 181.6 lb", high: "High 188.4 lb"
)

private func weighIn(_ day: String, _ weight: Double, _ avg: Double, _ goal: Double?) -> WeighIn {
    WeighIn(day: day, weightLb: weight, avgLb: avg, goalLb: goal)
}

/// Made-up logs for the chart's edges, newest first as the server sends them.
private let acrossTheClockChange = [weighIn("2026-11-03", 200, 200.5, nil), weighIn("2026-11-01", 201, 201, nil), weighIn("2026-10-31", 201.4, 201.4, nil)]
private let flat = [weighIn("2026-12-02", 150, 150, 150), weighIn("2026-12-01", 150, 150, 150)]
private let planBeganOnTheLast = [weighIn("2026-12-05", 180, 181, 180), weighIn("2026-12-03", 182, 182, nil)]
private let noPlan = [weighIn("2026-12-05", 180, 181, nil), weighIn("2026-12-03", 182, 182, nil)]

/// `[weigh-ins, summary, zone, what the page draws]`.
private let chartCases: [(weights: [WeighIn], summary: WeightSummary?, zone: String, drawn: DrawnChart)] = [
    (try! weights(ServerAnswers.weightsSeveral).weights, try! weights(ServerAnswers.weightsSeveral).summary, "America/New_York", severalDrawn),
    (try! weights(ServerAnswers.weightsSeveral).weights, try! weights(ServerAnswers.weightsSeveral).summary, "UTC", severalDrawn),
    (try! weights(ServerAnswers.weightsAfterSave).weights, try! weights(ServerAnswers.weightsAfterSave).summary, "America/New_York", afterSaveDrawn),
    // New York's clocks went back an hour on 2026-11-01, so that day is 25 hours long there.
    (acrossTheClockChange, WeightSummary(day: "2026-11-04", avgLb: 200.5, goalLb: nil), "America/New_York", DrawnChart(
        lines: [("raw", "8.0,8.0 101.4,37.7 292.0,112.0"), ("avg", "8.0,8.0 101.4,37.7 292.0,74.9")],
        spoken: "Weight from 200 to 201.4 pounds over 3 entries", low: "Low 200 lb", high: "High 201.4 lb"
    )),
    (acrossTheClockChange, WeightSummary(day: "2026-11-04", avgLb: 200.5, goalLb: nil), "UTC", DrawnChart(
        lines: [("raw", "8.0,8.0 102.7,37.7 292.0,112.0"), ("avg", "8.0,8.0 102.7,37.7 292.0,74.9")],
        spoken: "Weight from 200 to 201.4 pounds over 3 entries", low: "Low 200 lb", high: "High 201.4 lb"
    )),
    // Every point the same weight: the range is taken as 1, so the lines lie along the foot.
    (flat, WeightSummary(day: "2026-12-02", avgLb: 150, goalLb: 150), "UTC", DrawnChart(
        lines: [("raw", "8.0,112.0 292.0,112.0"), ("avg", "8.0,112.0 292.0,112.0"), ("goal", "8.0,112.0 292.0,112.0")],
        spoken: "Weight from 150 to 150 pounds over 2 entries", low: "Low 150 lb", high: "High 150 lb"
    )),
    // One weigh-in on the goal line, and today's point on it, make a goal line of two points that runs on
    // past the last weigh-in.
    (planBeganOnTheLast, WeightSummary(day: "2026-12-09", avgLb: 181, goalLb: 179.2), "America/New_York", DrawnChart(
        lines: [("raw", "8.0,8.0 102.7,82.3"), ("avg", "8.0,8.0 102.7,45.1"), ("goal", "102.7,82.3 292.0,112.0")],
        spoken: "Weight from 179.2 to 182 pounds over 2 entries", low: "Low 179.2 lb", high: "High 182 lb"
    )),
    (noPlan, nil, "UTC", DrawnChart(
        lines: [("raw", "8.0,8.0 292.0,112.0"), ("avg", "8.0,8.0 292.0,60.0")],
        spoken: "Weight from 180 to 182 pounds over 2 entries", low: "Low 180 lb", high: "High 182 lb"
    )),
]

/// The page writes each point to a tenth; the app keeps it whole, so each is within 0.05 of the page's.
private func matches(_ line: WeightChart.Line, _ written: String) -> Bool {
    let pairs = written.split(separator: " ").map { $0.split(separator: ",").compactMap { Double($0) } }
    guard pairs.count == line.points.count else { return false }
    return zip(line.points, pairs).allSatisfy { point, pair in
        pair.count == 2 && abs(point.x - pair[0]) <= 0.05 + 1e-9 && abs(point.y - pair[1]) <= 0.05 + 1e-9
    }
}

@Test func theChartDrawsWhatThePageDraws() throws {
    for (i, row) in chartCases.enumerated() {
        let zone = try #require(TimeZone(identifier: row.zone))
        let chart = try #require(WeightChart(weights: row.weights, summary: row.summary, in: zone), "row \(i)")
        #expect(chart.lines.map { $0.kind.rawValue } == row.drawn.lines.map { $0.kind }, "row \(i)")
        for (line, drawn) in zip(chart.lines, row.drawn.lines) {
            #expect(matches(line, drawn.points), "row \(i) \(drawn.kind): \(line.points)")
        }
        #expect(chart.spoken == row.drawn.spoken, "row \(i)")
        #expect(chart.lowText == row.drawn.low, "row \(i)")
        #expect(chart.highText == row.drawn.high, "row \(i)")
    }
}

@Test func theLegendNamesOnlyTheLinesDrawn() throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    let several = try weights(ServerAnswers.weightsSeveral)
    let withGoal = try #require(WeightChart(weights: several.weights, summary: several.summary, in: utc))
    #expect(withGoal.lines.map(\.label) == ["Each weigh-in", "7-day average", "Goal"])
    let without = try #require(WeightChart(weights: noPlan, summary: nil, in: utc))
    #expect(without.lines.map(\.label) == ["Each weigh-in", "7-day average"])
}

/// With fewer than two weigh-ins the page draws no chart.
@Test func noChartUnderTwoWeighIns() throws {
    #expect(WeightChart(weights: try weights(ServerAnswers.weightsNone).weights, summary: nil) == nil)
    let one = try weights(ServerAnswers.weightsOne)
    #expect(WeightChart(weights: one.weights, summary: one.summary) == nil)
}

// ---- the weigh-in log

@Test func theLogSaysWhatThePageSays() throws {
    #expect(WeighInLog.noun(1) == "weigh-in")
    #expect(WeighInLog.noun(0) == "weigh-ins")
    #expect(WeighInLog.noun(12) == "weigh-ins")
    #expect(WeighInLog.newestShown(shown: 12, total: 12) == nil)
    #expect(WeighInLog.newestShown(shown: 365, total: 10_000) == "The newest 365 are shown.")
    let newest = try #require(try weights(ServerAnswers.weightsSeveral).weights.first)
    #expect(WeighInLog.average(newest) == "avg 185.6")
    #expect(WeighInLog.weight(newest) == "185.3 lb")
    #expect(WeighInLog.weight(WeighIn(day: "2026-12-01", weightLb: 200, avgLb: 200, goalLb: nil)) == "200 lb")
    #expect(WeighInLog.changeLabel(newest) == "Change the weight for 2026-12-08")
    #expect(WeighInLog.deleteLabel(newest) == "Delete weight for 2026-12-08")
}

/// The app's own question before a delete names the weigh-in as its entry shows it.
@Test func theDeleteQuestionNamesTheWeighIn() throws {
    let newest = try #require(try weights(ServerAnswers.weightsSeveral).weights.first)
    #expect(WeighInLog.deleteQuestion(newest, day: "Yesterday") == "Delete the weigh-in for Yesterday, 185.3 lb?")
    let round = WeighIn(day: "2026-11-25", weightLb: 200, avgLb: 200, goalLb: nil)
    #expect(WeighInLog.deleteQuestion(round, day: "Wed, Nov 25") == "Delete the weigh-in for Wed, Nov 25, 200 lb?")
}
