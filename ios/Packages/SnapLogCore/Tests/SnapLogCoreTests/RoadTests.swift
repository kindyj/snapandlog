import Foundation
import SnapLogCore
import Testing

// The Weight screen's lead card and road (`leadCard`, `roadBar`, `roadCard` and `roadRow` in
// public/app.js), on the server's own answers (RoadAnswers.swift and WeightAnswers.swift) and on a few
// roads made up for the edges. The website has no unit tests for what these draw. Every expected word
// here was read from Node 22 running the page's own functions, cut out of public/app.js at commit
// 16b48cb, on the same answer with today as 2026-12-09, `h()` building a plain tree, and `roadDay`
// standing in as `stamp` below, since a phone and Linux write a date differently. Those for the long
// road and the bars made up beside it were read again on 2026-12-24, from the same functions at commit
// 8b56834, when the long road's answer was printed again (RoadAnswers.swift).

private let today = "2026-12-09"

private func answer(_ text: String) throws -> WeightsAnswer {
    try JSONDecoder().decode(WeightsAnswer.self, from: Data(text.utf8))
}

private func road(_ text: String) throws -> Road {
    try #require(try answer(text).road)
}

/// Stands in for the date as the phone writes it: "[2026-12-25]", or "[2027-01-14 y]" with its year.
private func stamp(_ day: String, _ withYear: Bool) -> String {
    withYear ? "[\(day) y]" : "[\(day)]"
}

/// One row as the page draws it: whether it starts with "Next ", the thing, its weight, its day.
private typealias Drawn = (next: Bool, thing: String, weight: String?, when: String?)

private func drawn(_ rows: [Road.Row]) -> [RoadCard.RowWords] {
    rows.map { RoadCard.words($0, today: today, written: stamp) }
}

private func same(_ words: [RoadCard.RowWords], _ expected: [Drawn]) -> Bool {
    words.count == expected.count && zip(words, expected).allSatisfy { word, row in
        word.next == (row.next ? "Next " : nil) && word.thing == row.thing && word.weight == row.weight && word.when == row.when
    }
}

/// Every row of a card, in the page's order: the passed rows (only when their fold is open), now, the
/// rows ahead that are shown, the goal weight.
private func rows(_ card: RoadCard, passedOpen: Bool, allOpen: Bool) -> [RoadCard.RowWords] {
    drawn((passedOpen ? card.passed : []) + card.now + card.aheadShown(allOpen: allOpen) + (card.goal.map { [$0] } ?? []))
}

// ---- the road as the server sends it

@Test func theRoadIsReadAsTheServerSendsIt() throws {
    let long = try road(ServerAnswers.weightsRoadLong)
    #expect(long.state == .losing)
    #expect(long.avgLb == 247.8)
    #expect(long.startLb == 268)
    #expect(long.goalLb == 214)
    #expect(long.toGoLb == 33.8)
    let bar = try #require(long.bar)
    #expect(bar.at == 0.3741)
    #expect(bar.ticks.count == 10)
    #expect(bar.ticks.first == Road.Tick(weightLb: 260, at: 0.1481, reached: true, next: false))
    #expect(bar.ticks[3] == Road.Tick(weightLb: 247.5, at: 0.3796, reached: false, next: true))
    #expect(long.rows.count == 17)
    #expect(long.rows.map(\.kind) == [
        .start, .mark, .date, .waist, .mark, .now, .waist, .mark, .waist, .date, .shirt, .mark, .date, .waist, .mark, .date, .goal,
    ])
    #expect(long.rows[0] == Road.Row(kind: .start, weightLb: 268, day: "2026-09-01", reached: true, passed: true))
    #expect(long.rows[2] == Road.Row(kind: .date, day: "2026-10-27", reached: true, passed: true, name: "Old trip"))
    #expect(long.rows[3] == Road.Row(kind: .waist, weightLb: 258.8, day: "2026-11-01", reached: true, passed: true, waistIn: 46))
    #expect(long.rows[6] == Road.Row(kind: .waist, weightLb: 247.5, day: "2026-10-27", next: true, waistIn: 44))
    #expect(long.rows[10] == Road.Row(kind: .shirt, weightLb: 230.8, day: "2026-12-15", size: "L"))
    #expect(long.rows[12] == Road.Row(kind: .date, weightLb: 227.4, day: "2026-12-25", name: "Christmas", yearly: true))
    #expect(long.rows[16] == Road.Row(kind: .goal, weightLb: 214, day: "2027-02-06"))

    #expect(try answer(ServerAnswers.weightsNone).road == nil)
    let one = try road(ServerAnswers.weightsOne)
    #expect(one.state == .noGoal)
    #expect(one.startLb == nil)
    #expect(one.goalLb == nil)
    #expect(one.toGoLb == nil)
    #expect(one.bar == nil)
    #expect(one.rows == [
        Road.Row(kind: .now, weightLb: 142.5, day: "2026-12-09"),
        Road.Row(kind: .mark, weightLb: 140, next: true),
        Road.Row(kind: .mark, weightLb: 130),
    ])
    #expect(try road(ServerAnswers.weightsRoadReached).state == .reached)
    #expect(try road(ServerAnswers.weightsRoadGaining).state == .gaining)
}

/// A server from before the road sends none: `log.road ?? null`.
@Test func anAnswerWithNoRoadHasNone() throws {
    let before = #"{"weights":[],"weigh_ins":0,"summary":null}"#
    #expect(try answer(before).road == nil)
}

// ---- the lead card

/// `[answer, the big line, the sentences under it, whether "Set a goal weight" is offered]`.
private let leadCases: [(answer: String, big: RoadLead.Big, lines: [String], offers: Bool)] = [
    (ServerAnswers.weightsRoadLong, .toGo("33.8"), ["Your 7-day average is 247.8 lb, 15.2 lb above today's goal of 232.6 lb."], false),
    (ServerAnswers.weightsSeveral, .toGo("15.5"), ["Your 7-day average is 185.5 lb, 1 lb under today's goal of 186.5 lb."], false),
    (ServerAnswers.weightsRoadNoPace, .toGo("18.2"), ["Your 7-day average is 198.2 lb, 2.8 lb under today's goal of 201 lb."], false),
    (ServerAnswers.weightsRoadReached, .reached, ["Your 7-day average is 169.6 lb, 1.7 lb under today's goal of 171.3 lb."], false),
    (ServerAnswers.weightsRoadGaining, .average("142.5"), ["Your goal weight is 150 lb, 7.5 lb above your average.", "Up 2.5 lb from 140 lb in 38 days."], false),
    (ServerAnswers.weightsRoadNoGoal, .average("198.2"), ["Down 2.8 lb from 201 lb in 38 days."], true),
    (ServerAnswers.weightsOne, .average("142.5"), [], true),
]

@Test func theLeadCardSaysWhatThePageSays() throws {
    for (i, row) in leadCases.enumerated() {
        let read = try answer(row.answer)
        let lead = RoadLead(road: try #require(read.road), summary: try #require(read.summary))
        #expect(lead.big == row.big, "row \(i)")
        #expect(lead.lines == row.lines, "row \(i)")
        #expect(lead.offersGoalWeight == row.offers, "row \(i)")
        // The bar is drawn only with what is left or "Goal reached".
        let averageLeads: Bool
        if case .average = row.big { averageLeads = true } else { averageLeads = false }
        #expect((lead.bar == nil) == averageLeads, "row \(i)")
    }
    #expect(RoadLead.unitToGo == " lb to go")
    #expect(RoadLead.unit == " lb")
    #expect(RoadLead.reachedWords == "Goal reached")
    #expect(RoadLead.averageLabel == "Your 7-day average")
}

@Test func theAverageSentenceComparesTheAverageWithTodaysGoal() {
    #expect(RoadLead.averageSentence(WeightSummary(day: today, avgLb: 201, goalLb: nil)) == "Your 7-day average is 201 lb.")
    #expect(RoadLead.averageSentence(WeightSummary(day: today, avgLb: 243.7, goalLb: 243.7)) == "Your 7-day average is 243.7 lb, right on today's goal.")
    #expect(RoadLead.averageSentence(WeightSummary(day: today, avgLb: 262.6, goalLb: 263.2)) == "Your 7-day average is 262.6 lb, 0.6 lb under today's goal of 263.2 lb.")
}

/// Gaining with the average at or over the goal weight; one day is "1 day"; on the plan's first day
/// (0 days) nothing is said of how far the person has come.
@Test func theLeadCardWithoutABar() {
    let gained = Road(state: .gaining, avgLb: 151, startLb: 140, goalLb: 150)
    let oneDay = WeightSummary(day: today, avgLb: 151, goalLb: 140, startLb: 140, lostLb: -11, days: 1)
    let lead = RoadLead(road: gained, summary: oneDay)
    #expect(lead.big == .average("151"))
    #expect(lead.bar == nil)
    #expect(lead.lines == ["You have reached your goal weight of 150 lb.", "Up 11 lb from 140 lb in 1 day."])
    #expect(!lead.offersGoalWeight)

    let firstDay = WeightSummary(day: today, avgLb: 151, goalLb: 151, startLb: 151, lostLb: 0, days: 0)
    let none = RoadLead(road: Road(state: .noGoal, avgLb: 151, startLb: 151), summary: firstDay)
    #expect(none.lines == [])
    #expect(none.offersGoalWeight)
}

// ---- the bar

/// What the page draws for an answer's bar: the fill's width and each tick's place as percentages, the
/// ticks' classes, the label over the next tick, the two ends, and the `aria-label`.
private struct DrawnBar {
    let fill: Double
    let ticks: [(at: Double, reached: Bool, next: Bool)]
    let label: (text: String, at: Double, anchor: RoadBar.Anchor)?
    let ends: [String]
    let said: String
}

private let longBar = DrawnBar(
    fill: 37.41,
    ticks: [
        (14.81, true, false), (17.04, true, false), (33.33, true, false), (37.96, false, true), (51.85, false, false),
        (58.7, false, false), (68.89, false, false), (70.37, false, false), (79.63, false, false), (88.89, false, false),
    ],
    label: ("247.5 lb", 37.96, .middle),
    ends: ["Start 268 lb", "Goal 214 lb"],
    said: "From 268 lb at the start to your goal of 214 lb. Your 7-day average is 247.8 lb, and the next milestone is 247.5 lb."
)

private let barCases: [(road: Road, drawn: DrawnBar)] = [
    (try! road(ServerAnswers.weightsRoadLong), longBar),
    (try! road(ServerAnswers.weightsSeveral), DrawnBar(
        fill: 15.76, ticks: [(45.65, false, true)], label: ("180 lb", 45.65, .middle), ends: ["Start 188.4 lb", "Goal 170 lb"],
        said: "From 188.4 lb at the start to your goal of 170 lb. Your 7-day average is 185.5 lb, and the next milestone is 180 lb."
    )),
    (try! road(ServerAnswers.weightsRoadNoPace), DrawnBar(
        fill: 13.33, ticks: [(4.76, true, false), (52.38, false, true)], label: ("190 lb", 52.38, .middle), ends: ["Start 201 lb", "Goal 180 lb"],
        said: "From 201 lb at the start to your goal of 180 lb. Your 7-day average is 198.2 lb, and the next milestone is 190 lb."
    )),
    // Reached: full, with no tick and so no label.
    (try! road(ServerAnswers.weightsRoadReached), DrawnBar(
        fill: 100, ticks: [], label: nil, ends: ["Start 176 lb", "Goal 170 lb"],
        said: "From 176 lb at the start to your goal of 170 lb. Your 7-day average is 169.6 lb."
    )),
    // Made up: the next tick near the bar's start, where the label starts at its tick (`.atstart`).
    (Road(state: .losing, avgLb: 262.6, startLb: 268, goalLb: 214, toGoLb: 48.6, bar: Road.Bar(at: 0.1, ticks: [
        Road.Tick(weightLb: 260, at: 0.1, reached: false, next: true),
    ])), DrawnBar(
        fill: 10, ticks: [(10, false, true)], label: ("260 lb", 10, .start), ends: ["Start 268 lb", "Goal 214 lb"],
        said: "From 268 lb at the start to your goal of 214 lb. Your 7-day average is 262.6 lb, and the next milestone is 260 lb."
    )),
    // Near its end, where the label ends at its tick (`.atend`).
    (Road(state: .losing, avgLb: 217, startLb: 268, goalLb: 214, toGoLb: 3, bar: Road.Bar(at: 0.94, ticks: [
        Road.Tick(weightLb: 260, at: 0.16, reached: true, next: false), Road.Tick(weightLb: 220, at: 0.96, reached: false, next: true),
    ])), DrawnBar(
        fill: 94, ticks: [(16, true, false), (96, false, true)], label: ("220 lb", 96, .end), ends: ["Start 268 lb", "Goal 214 lb"],
        said: "From 268 lb at the start to your goal of 214 lb. Your 7-day average is 217 lb, and the next milestone is 220 lb."
    )),
    // At 15% and at 85% exactly the label is still over its tick's middle.
    (Road(state: .losing, avgLb: 266.9, startLb: 268, goalLb: 214, toGoLb: 52.9, bar: Road.Bar(at: 0.02, ticks: [
        Road.Tick(weightLb: 260, at: 0.15, reached: false, next: true), Road.Tick(weightLb: 220, at: 0.85, reached: false, next: false),
    ])), DrawnBar(
        fill: 2, ticks: [(15, false, true), (85, false, false)], label: ("260 lb", 15, .middle), ends: ["Start 268 lb", "Goal 214 lb"],
        said: "From 268 lb at the start to your goal of 214 lb. Your 7-day average is 266.9 lb, and the next milestone is 260 lb."
    )),
]

/// A place the app keeps as a fraction is the page's percentage over 100.
private func near(_ fraction: Double, _ percent: Double) -> Bool {
    abs(fraction * 100 - percent) < 1e-9
}

@Test func theBarIsDrawnAsThePageDrawsIt() throws {
    for (i, row) in barCases.enumerated() {
        let bar = try #require(RoadBar(road: row.road), "row \(i)")
        #expect(near(bar.filled, row.drawn.fill), "row \(i): \(bar.filled)")
        #expect(bar.ticks.count == row.drawn.ticks.count, "row \(i)")
        for (tick, drawn) in zip(bar.ticks, row.drawn.ticks) {
            #expect(near(tick.at, drawn.at) && tick.reached == drawn.reached && tick.next == drawn.next, "row \(i): \(tick)")
        }
        if let label = row.drawn.label {
            let next = try #require(bar.nextLabel, "row \(i)")
            #expect(next.text == label.text, "row \(i)")
            #expect(near(next.at, label.at), "row \(i)")
            #expect(next.anchor == label.anchor, "row \(i)")
        } else {
            #expect(bar.nextLabel == nil, "row \(i)")
        }
        #expect([bar.startText, bar.goalText] == row.drawn.ends, "row \(i)")
        #expect(bar.spoken == row.drawn.said, "row \(i)")
    }
}

@Test func noBarWhenTheServerSendsNone() throws {
    #expect(RoadBar(road: try road(ServerAnswers.weightsRoadGaining)) == nil)
    #expect(RoadBar(road: try road(ServerAnswers.weightsRoadNoGoal)) == nil)
    #expect(RoadBar(road: try road(ServerAnswers.weightsOne)) == nil)
}

// ---- the road

private let longPassed: [Drawn] = [
    (false, "Start", "268 lb", "Started [2026-09-01]"),
    (false, "260 lb", nil, "Reached [2026-10-01]"),
    (false, "Old trip", nil, "[2026-10-27]"),
    (false, "Pants size 46", "258.8 lb", "Reached [2026-11-01]"),
    (false, "250 lb", nil, "Reached [2026-12-05]"),
]
private let longNow: Drawn = (false, "Now", "247.8 lb", "Today, your 7-day average")
/// The first four ahead. Three are behind the goal line ("Was due"); the date is today's.
private let longFirstFour: [Drawn] = [
    (true, "Pants size 44", "247.5 lb", "Was due [2026-10-27]"),
    (false, "240 lb", nil, "Was due [2026-11-18]"),
    (false, "Pants size 42", "236.3 lb", "Was due [2026-11-29]"),
    (false, "Weigh-in with Sam", "232.6 lb", "Today"),
]
/// The six behind "Show all": a day in another year is written with its year, and a yearly date says so.
/// The birthday falls after the goal's day, so the goal line has no weight for it.
private let longRest: [Drawn] = [
    (false, "Shirt size L", "230.8 lb", "[2026-12-15]"),
    (false, "230 lb", nil, "[2026-12-17]"),
    (false, "Christmas", "227.4 lb", "[2026-12-25], every year"),
    (false, "Pants size 40", "225 lb", "[2027-01-02 y]"),
    (false, "220 lb", nil, "[2027-01-18 y]"),
    (false, "Birthday", nil, "[2027-03-14 y], every year"),
]
private let longGoal: Drawn = (false, "Goal weight", "214 lb", "[2027-02-06 y]")

@Test func aLongRoadFoldsWhatIsPassedAndShowsTheFirstFourAhead() throws {
    let card = try #require(RoadCard(answer: try answer(ServerAnswers.weightsRoadLong)))
    #expect(card.fold == "✓ 3 milestones reached, 1 date passed")
    #expect(same(rows(card, passedOpen: false, allOpen: false), [longNow] + longFirstFour + [longGoal]))
    #expect(card.showAll(allOpen: false) == "Show all (6 more)")
    #expect(same(rows(card, passedOpen: true, allOpen: true), longPassed + [longNow] + longFirstFour + longRest + [longGoal]))
    #expect(card.showAll(allOpen: true) == "Show fewer")
    #expect(card.notes == [
        "Sizes are an estimate. They assume your waist shrinks in step with your weight, and each shirt size is an equal step in weight, counting up from XXS, and that you follow your goal line.",
    ])
}

/// `[answer, the fold's words, the rows with the fold open, the notes]`. None has more than four ahead.
/// Those with no special date and no size end with the note that points at Edit (RoadEditorTests.swift).
/// The notes were read again from the page at commit 142544b, with the dates and sizes the answers carry.
private let cardCases: [(answer: String, fold: String?, rows: [Drawn], notes: [String])] = [
    (ServerAnswers.weightsSeveral, "✓ Where you started", [
        (false, "Start", "188.4 lb", "Started [2026-11-25]"),
        (false, "Now", "185.5 lb", "Today, your 7-day average"),
        (true, "180 lb", nil, "[2027-01-28 y]"),
        (false, "Goal weight", "170 lb", "[2027-04-18 y]"),
    ], [RoadEditor.note]),
    (ServerAnswers.weightsRoadReached, "✓ Where you started", [
        (false, "Start", "176 lb", "Started [2026-11-01]"),
        (false, "Now", "169.6 lb", "Today, your 7-day average"),
        (false, "Goal weight", "170 lb", "Reached [2026-12-08]"),
    ], [RoadEditor.note]),
    // Gaining: the goal weight is next, with no day, and nothing is said about days.
    (ServerAnswers.weightsRoadGaining, "✓ Where you started", [
        (false, "Start", "140 lb", "Started [2026-11-01]"),
        (false, "Now", "142.5 lb", "Today, your 7-day average"),
        (true, "Goal weight", "150 lb", nil),
    ], [RoadEditor.note]),
    (ServerAnswers.weightsRoadNoGoal, "✓ Where you started", [
        (false, "Start", "201 lb", "Started [2026-11-01]"),
        (false, "Now", "198.2 lb", "Today, your 7-day average"),
        (true, "Pants size 36", "190.4 lb", nil),
        (false, "190 lb", nil, nil),
        (false, "180 lb", nil, nil),
        (false, "Pants size 34", "179.8 lb", nil),
    ], ["Set a goal weight to see when you should reach each one.", "Sizes are an estimate. They assume your waist shrinks in step with your weight."]),
    (ServerAnswers.weightsRoadNoPace, "✓ 1 milestone reached", [
        (false, "Start", "201 lb", "Started [2026-11-01]"),
        (false, "200 lb", nil, "Reached [2026-12-08]"),
        (false, "Now", "198.2 lb", "Today, your 7-day average"),
        (true, "190 lb", nil, nil),
        (false, "Goal weight", "180 lb", nil),
    ], ["Choose a weekly pace above zero in Settings to see dates.", RoadEditor.note]),
    // No plan: nothing passed, so no fold.
    (ServerAnswers.weightsOne, nil, [
        (false, "Now", "142.5 lb", "Today, your 7-day average"),
        (true, "140 lb", nil, nil),
        (false, "130 lb", nil, nil),
    ], ["Set a goal weight to see when you should reach each one.", RoadEditor.note]),
]

@Test func theRoadSaysWhatThePageSays() throws {
    for (i, row) in cardCases.enumerated() {
        let card = try #require(RoadCard(answer: try answer(row.answer)), "row \(i)")
        #expect(card.fold == row.fold, "row \(i)")
        let words = rows(card, passedOpen: true, allOpen: false)
        #expect(same(words, row.rows), "row \(i): \(words)")
        #expect(card.showAll(allOpen: false) == nil, "row \(i)")
        #expect(card.showAll(allOpen: true) == nil, "row \(i)")
        #expect(card.notes == row.notes, "row \(i)")
    }
}

/// Made up: two dates gone by and a milestone reached on no day the log shows; a goal weight reached
/// while gaining; a name with markup in it, which is text. Each has something behind Edit, so no note
/// points at it.
@Test func rowsPassedWithNoDayAndDatesGoneBy() {
    let gained = Road(state: .gaining, avgLb: 151, startLb: 140, goalLb: 150, rows: [
        Road.Row(kind: .start, weightLb: 140, day: "2025-12-01", reached: true, passed: true),
        Road.Row(kind: .date, day: "2026-01-02", reached: true, passed: true, name: "Trip"),
        Road.Row(kind: .date, day: "2026-03-02", reached: true, passed: true, name: "<b>Party</b>"),
        Road.Row(kind: .mark, weightLb: 240, reached: true, passed: true),
        Road.Row(kind: .now, weightLb: 151, day: today),
        Road.Row(kind: .goal, weightLb: 150, reached: true),
    ])
    let card = RoadCard(road: gained, nothingAdded: false)
    #expect(card.fold == "✓ 1 milestone reached, 2 dates passed")
    #expect(same(rows(card, passedOpen: true, allOpen: false), [
        (false, "Start", "140 lb", "Started [2025-12-01 y]"),
        (false, "Trip", nil, "[2026-01-02]"),
        (false, "<b>Party</b>", nil, "[2026-03-02]"),
        (false, "240 lb", nil, "Reached"),
        (false, "Now", "151 lb", "Today, your 7-day average"),
        (false, "Goal weight", "150 lb", "Reached"),
    ]))
    #expect(card.notes == [])

    let oneDate = Road(state: .noGoal, avgLb: 151, startLb: 151, rows: [
        Road.Row(kind: .date, day: "2026-01-02", reached: true, passed: true, name: "Trip"),
        Road.Row(kind: .now, weightLb: 151, day: today),
        Road.Row(kind: .shirt, weightLb: 140.5, next: true, size: "L"),
    ])
    let shirt = RoadCard(road: oneDate, nothingAdded: false)
    #expect(shirt.fold == "✓ 1 date passed")
    #expect(same(rows(shirt, passedOpen: false, allOpen: false), [
        (false, "Now", "151 lb", "Today, your 7-day average"),
        (true, "Shirt size L", "140.5 lb", nil),
    ]))
    #expect(shirt.notes == [
        "Set a goal weight to see when you should reach each one.",
        "Sizes are an estimate. They assume each shirt size is an equal step in weight, counting up from XXS.",
    ])
}

/// "Show all" counts what it hides: five ahead is one more.
@Test func showAllAppearsPastFourAhead() {
    let marks = [240.0, 230, 220, 210, 200].map { Road.Row(kind: .mark, weightLb: $0) }
    let five = RoadCard(road: Road(state: .losing, avgLb: 245, rows: [Road.Row(kind: .now, weightLb: 245, day: today)] + marks), nothingAdded: false)
    #expect(five.aheadShown(allOpen: false).map(\.weightLb) == [240, 230, 220, 210])
    #expect(five.showAll(allOpen: false) == "Show all (1 more)")
    #expect(five.aheadShown(allOpen: true).count == 5)
    let four = RoadCard(road: Road(state: .losing, avgLb: 245, rows: Array(marks.prefix(4))), nothingAdded: false)
    #expect(four.showAll(allOpen: false) == nil)
}

/// `roadDay`: the year is written when the day is not in today's year.
@Test func aDayInAnotherYearIsWrittenWithItsYear() {
    #expect(!RoadCard.showsYear("2026-12-25", today: "2026-12-09"))
    #expect(RoadCard.showsYear("2027-01-14", today: "2026-12-09"))
    #expect(RoadCard.showsYear("2025-12-31", today: "2026-01-01"))
}

@Test func theCardsOwnWords() {
    #expect(RoadCard.title == "What comes next")
    #expect(RoadCard.empty == "Log your weight above, and your milestones show here.")
}
