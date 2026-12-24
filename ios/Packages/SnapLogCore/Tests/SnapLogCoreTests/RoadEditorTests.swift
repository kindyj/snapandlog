import Foundation
import SnapLogCore
import Testing

// The editor behind the road's Edit (`editPanel`, `dateEntry`, `dateFormView`, `sizeEntry`, `SIZE_CARDS`
// and the US holidays in public/app.js), on the server's own answers (EditorAnswers.swift,
// RoadAnswers.swift and WeightAnswers.swift). Every expected word, and every holiday's day, was read from
// Node 22 running the page's own functions, cut out of public/app.js at commit 142544b, on the same
// answers with today as 2026-12-09, `h()` building a plain tree, `roadDay` standing in as `stamp` below and
// `monthDay` as `monthDay` below, since a phone and Linux write a date differently. The holidays' tests
// of test/road.test.js are ported too, with their second ways to the same days. The checks Safari makes
// on the forms' fields follow WebKit's source, read at its main on 2026-12-09; Safari itself was not run.

private let today = "2026-12-09"

private func answer(_ text: String) throws -> WeightsAnswer {
    try JSONDecoder().decode(WeightsAnswer.self, from: Data(text.utf8))
}

/// Stands in for the date as the phone writes it: "[2026-12-25]", or "[2027-01-14 y]" with its year.
private func stamp(_ day: String, _ withYear: Bool) -> String {
    withYear ? "[\(day) y]" : "[\(day)]"
}

/// Stands in for a month and day as the phone writes them: "{12-25}".
private func monthDay(_ day: String) -> String {
    "{\(String(day.dropFirst(5)))}"
}

private func refusal(_ status: Int, _ body: String) throws -> RoadEditRefusal {
    RoadEditRefusal.from(try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil)))
}

// ---- the answer

@Test func theDatesAndSizesAreReadAsTheServerSendsThem() throws {
    let dates = try answer(ServerAnswers.weightsDates)
    #expect(dates.specialDates == [
        SpecialDate(id: 1, name: "Christmas Day", day: "2026-12-25", yearly: true),
        SpecialDate(id: 2, name: "Beach trip", day: "2027-01-10", yearly: false),
    ])
    #expect(dates.waist == nil)
    #expect(dates.shirt == nil)
    #expect(try answer(ServerAnswers.weightsDateChanged).specialDates[1] == SpecialDate(id: 2, name: "Lake trip", day: "2027-01-11", yearly: false))
    #expect(try answer(ServerAnswers.weightsOneDate).specialDates.map(\.id) == [1])

    let sizes = try answer(ServerAnswers.weightsSizes)
    #expect(sizes.specialDates.isEmpty)
    #expect(sizes.waist == WaistPair(waistIn: 36.5, weightLb: 185.5, nowIn: 36.5, smallerSizes: 1))
    #expect(sizes.shirt == ShirtPair(size: "XL", weightLb: 185.5, smallerSizes: 0))
    #expect(try answer(ServerAnswers.weightsShirtOnly).waist == nil)

    // In the server's order, by day as saved (`ORDER BY day, id`): a birthday's day has its year of birth.
    let long = try answer(ServerAnswers.weightsRoadLong)
    #expect(long.specialDates.map(\.name) == ["Birthday", "Old trip", "Weigh-in with Sam", "Christmas"])
    #expect(long.specialDates[0] == SpecialDate(id: 3, name: "Birthday", day: "1985-03-14", yearly: true))
    #expect(long.waist == WaistPair(waistIn: 48, weightLb: 270, nowIn: 44.1, smallerSizes: 4))
    #expect(long.shirt == ShirtPair(size: "XL", weightLb: 277, smallerSizes: 1))

    let none = try answer(ServerAnswers.weightsNone)
    #expect(none.specialDates.isEmpty && none.waist == nil && none.shirt == nil)
    // No 7-day average: `now_in` is null.
    let noAverage = ServerAnswers.weightsWaist.replacingOccurrences(of: #""now_in":36.5"#, with: #""now_in":null"#)
    #expect(noAverage != ServerAnswers.weightsWaist)
    #expect(try answer(noAverage).waist?.nowIn == nil)
}

/// `log.special_dates ?? []`: a server from before the special dates sends none, nor any size.
@Test func anAnswerFromBeforeTheDatesHasNone() throws {
    let before = try answer(#"{"weights":[],"weigh_ins":0,"summary":null}"#)
    #expect(before.specialDates.isEmpty)
    #expect(before.waist == nil && before.shirt == nil)
    #expect(!before.roadUnreadable)
}

/// A road this version cannot read, such as one with a row kind or a state a later server added, is
/// kept apart: the weigh-ins, the chart and the editor still show, and the road's card says why it is
/// empty. Anything else wrong with the answer still fails the whole of it.
@Test func aRoadThisVersionCannotReadIsKeptApart() throws {
    let newKind = ServerAnswers.weightsSeveral.replacingOccurrences(of: #""kind":"mark""#, with: #""kind":"milestone""#)
    let newState = ServerAnswers.weightsSeveral.replacingOccurrences(of: #""state":"losing""#, with: #""state":"paused""#)
    let notARoad = ServerAnswers.weightsSeveral.replacingOccurrences(of: #""road":{"#, with: #""road":7,"old":{"#)
    for text in [newKind, newState, notARoad] {
        #expect(text != ServerAnswers.weightsSeveral)
        let read = try answer(text)
        #expect(read.road == nil)
        #expect(read.roadUnreadable)
        #expect(read.weights.count == 12)
        #expect(read.summary?.avgLb == 185.5)
        #expect(RoadCard(answer: read) == nil)
    }
    #expect(RoadCard.unreadable == "This version of the app cannot show your road. Update the app to see it.")

    let readable = try answer(ServerAnswers.weightsSeveral)
    #expect(!readable.roadUnreadable)
    #expect(readable.road != nil)
    // A null road is no road, which the card says in the page's words (`RoadCard.empty`).
    let noRoad = try answer(ServerAnswers.weightsNone)
    #expect(noRoad.road == nil && !noRoad.roadUnreadable)

    let badWeighIn = ServerAnswers.weightsSeveral.replacingOccurrences(of: #""weight_lb":185.3"#, with: #""weight_lb":"185.3""#)
    #expect(badWeighIn != ServerAnswers.weightsSeveral)
    #expect(throws: DecodingError.self) { try answer(badWeighIn) }
}

// ---- the road card's head and its last note

/// `[answer, the notes under the road]`, for every answer printed. The page ends the road with "Add your
/// own dates..." while no date and no size is given, and draws Edit in the card's head whatever the road.
private let noteCases: [(answer: String, notes: [String])] = [
    (ServerAnswers.weightsSeveral, [RoadEditor.note]),
    (ServerAnswers.weightsDates, []),
    (ServerAnswers.weightsDateChanged, []),
    (ServerAnswers.weightsOneDate, []),
    (ServerAnswers.weightsWaist, ["Sizes are an estimate. They assume your waist shrinks in step with your weight, and that you follow your goal line."]),
    (ServerAnswers.weightsSizes, ["Sizes are an estimate. They assume your waist shrinks in step with your weight, and that you follow your goal line."]),
    // A shirt size with no smaller one before the goal weight: no size row, so no note about sizes, and
    // a size is given, so none about Edit.
    (ServerAnswers.weightsShirtOnly, []),
    (ServerAnswers.weightsRoadLong, ["Sizes are an estimate. They assume your waist shrinks in step with your weight, and each shirt size is an equal step in weight, counting up from XXS, and that you follow your goal line."]),
    (ServerAnswers.weightsRoadReached, [RoadEditor.note]),
    (ServerAnswers.weightsRoadGaining, [RoadEditor.note]),
    (ServerAnswers.weightsRoadNoGoal, ["Set a goal weight to see when you should reach each one.", "Sizes are an estimate. They assume your waist shrinks in step with your weight."]),
    (ServerAnswers.weightsRoadNoPace, ["Choose a weekly pace above zero in Settings to see dates.", RoadEditor.note]),
    (ServerAnswers.weightsOne, ["Set a goal weight to see when you should reach each one.", RoadEditor.note]),
]

@Test func theRoadsLastNotePointsAtEditUntilSomethingIsAdded() throws {
    for (i, row) in noteCases.enumerated() {
        let card = try #require(RoadCard(answer: try answer(row.answer)), "row \(i)")
        #expect(card.notes == row.notes, "row \(i): \(card.notes)")
    }
    // No road: the page says the card's one line, and no note.
    #expect(RoadCard(answer: try answer(ServerAnswers.weightsNone)) == nil)
    #expect(RoadEditor.note == "Add your own dates, such as a holiday or a trip, and your clothing sizes, with Edit.")
    #expect(RoadEditor.edit == "Edit")
    #expect(RoadEditor.editSpoken == "Edit your special dates and sizes")
}

// ---- the editor's words

@Test func theEditorsWordsAreThePages() {
    #expect(RoadEditor.title == "Your dates and sizes")
    #expect(RoadEditor.done == "Done")
    #expect(RoadEditor.datesHeading == "Special dates")
    #expect(RoadEditor.noDates == "A holiday, a trip, a birthday. Each shows on your road with the weight your goal line has that day.")
    #expect(RoadEditor.addDate == "Add a date")
    #expect(RoadEditor.sizesHeading == "Sizes")

    #expect(SpecialDateForm.pickHint == "Pick a holiday, or type your own below.")
    #expect(SpecialDateForm.nameLabel == "Name")
    #expect(SpecialDateForm.namePlaceholder == "e.g. Beach trip")
    #expect(SpecialDateForm.dayLabel == "Day")
    #expect(SpecialDateForm.yearlyLabel == "Repeats every year")
    #expect(SpecialDateForm.help == "A trip that lasts days: give its first day. A birthday or holiday: tick “Repeats every year”.")
    #expect(SpecialDateForm.cancel == "Cancel")
    // The page's `maxlength="60"`, and the server's `LIMITS.specialDateChars` printed with the answers.
    #expect(SpecialDateForm.nameMax == 60)
    #expect(SpecialDateForm.lastDay == "2100-12-31")

    #expect(SizeKind.waist.title == "Pants")
    #expect(SizeKind.waist.intro == "Give a waist size to see roughly when each smaller pants size should fit.")
    #expect(SizeKind.waist.add == "Add your waist size")
    #expect(SizeKind.waist.hint == "Enter the waist size on the pants that fit you, and what you weighed when they fitted.")
    #expect(SizeKind.waist.save == "Save waist size")
    #expect(SizeKind.waist.inputLabel == "Pants waist (in)")
    #expect(SizeKind.waist.changeLabel == "Change your waist size")
    #expect(SizeKind.waist.removeLabel == "Remove your waist size")
    #expect(SizeKind.waist.path == "/api/waist")
    #expect(SizeKind.shirt.title == "Shirt")
    #expect(SizeKind.shirt.intro == "Give a shirt size to see roughly when each smaller shirt size should fit.")
    #expect(SizeKind.shirt.add == "Add your shirt size")
    #expect(SizeKind.shirt.hint == "Enter the shirt size that fits you, and what you weighed when it fitted.")
    #expect(SizeKind.shirt.save == "Save shirt size")
    #expect(SizeKind.shirt.inputLabel == "Shirt size")
    #expect(SizeKind.shirt.changeLabel == "Change your shirt size")
    #expect(SizeKind.shirt.removeLabel == "Remove your shirt size")
    #expect(SizeKind.shirt.path == "/api/shirt")
    #expect(SizeForm.weightLabel == "Weight then (lb)")
    #expect(SizeForm.choose == "Choose")
    #expect(SizeForm.shirtSizes == ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"])
    #expect(SizeForm.cancel == "Cancel")
    #expect(SizeShown.noneSmallerWords == "No smaller size comes before your goal weight.")
    // The two number fields' `min`, `max` and `step`.
    #expect(NumberField.waist == NumberField(minimum: 20, maximum: 100, step: 0.5))
    #expect(NumberField.weight == NumberField(minimum: 20, maximum: 1500, step: 0.1))
}

// ---- the special dates

/// What the dates' part of the editor draws: whether "A holiday, a trip..." is said, each date listed
/// (its name, the line under it, and its buttons' labels), the form, and whether "Add a date" is offered.
private struct DrawnDates: Equatable {
    var noDates: Bool
    var entries: [[String]]
    var form: DrawnDateForm?
    var addDate: Bool
}

/// The form: its title, each holiday offered with its day as the page writes it, the name, the day and
/// the day field's `min`, the tick, the refusal said, and the Save button's words.
private struct DrawnDateForm: Equatable {
    var title: String
    var holidays: [[String]]
    var name: String
    var day: String
    var min: String
    var yearly: Bool
    var error: String?
    var save: String
}

private func drawn(_ answer: WeightsAnswer, _ form: SpecialDateForm?) -> DrawnDates {
    let entries = RoadEditor.listed(answer.specialDates, changing: form?.id).map { date in
        [
            date.name, SpecialDateEntry.when(date, today: today, written: stamp, monthDay: monthDay),
            SpecialDateEntry.changeLabel(date), SpecialDateEntry.removeLabel(date),
        ]
    }
    let shown = form.map { form in
        DrawnDateForm(
            title: form.title,
            holidays: form.suggestions(today: today, dates: answer.specialDates).map { [$0.name, stamp($0.day, RoadCard.showsYear($0.day, today: today))] },
            name: form.name, day: form.day, min: form.firstDay, yearly: form.yearly, error: form.error, save: form.saveTitle
        )
    }
    return DrawnDates(noDates: answer.specialDates.isEmpty, entries: entries, form: shown, addDate: form == nil)
}

private let firstFour = [
    ["Christmas Day", "[2026-12-25]"], ["New Year's Day", "[2027-01-01 y]"],
    ["Martin Luther King Jr. Day", "[2027-01-18 y]"], ["Valentine's Day", "[2027-02-14 y]"],
]

@Test func theDatesAreListedAsThePageListsThem() throws {
    let several = try answer(ServerAnswers.weightsSeveral)
    #expect(drawn(several, nil) == DrawnDates(noDates: true, entries: [], form: nil, addDate: true))
    #expect(drawn(several, SpecialDateForm()) == DrawnDates(noDates: true, entries: [], form: DrawnDateForm(
        title: "Add a date", holidays: firstFour, name: "", day: "", min: "2000-01-01", yearly: false, error: nil, save: "Save date"
    ), addDate: false))

    // A holiday the person has is not offered again.
    let dates = try answer(ServerAnswers.weightsDates)
    let christmas = ["Christmas Day", "{12-25}, every year", "Change Christmas Day", "Remove Christmas Day"]
    let trip = ["Beach trip", "[2027-01-10 y]", "Change Beach trip", "Remove Beach trip"]
    #expect(drawn(dates, SpecialDateForm()) == DrawnDates(noDates: false, entries: [christmas, trip], form: DrawnDateForm(
        title: "Add a date",
        holidays: [["New Year's Day", "[2027-01-01 y]"], ["Martin Luther King Jr. Day", "[2027-01-18 y]"], ["Valentine's Day", "[2027-02-14 y]"], ["Presidents' Day", "[2027-02-15 y]"]],
        name: "", day: "", min: "2000-01-01", yearly: false, error: nil, save: "Save date"
    ), addDate: false))

    // Change: the date's form, with no holidays, stands after the others in place of its entry.
    var changing = SpecialDateForm(changing: dates.specialDates[1])
    changing.error = "Give the date a name."
    #expect(drawn(dates, changing) == DrawnDates(noDates: false, entries: [christmas], form: DrawnDateForm(
        title: "Change this date", holidays: [], name: "Beach trip", day: "2027-01-10", min: "2000-01-01", yearly: false,
        error: "Give the date a name.", save: "Save changes"
    ), addDate: false))

    let long = try answer(ServerAnswers.weightsRoadLong)
    let oldTrip = ["Old trip", "[2026-10-27]", "Change Old trip", "Remove Old trip"]
    let sam = ["Weigh-in with Sam", "[2026-12-09]", "Change Weigh-in with Sam", "Remove Weigh-in with Sam"]
    let christmasLong = ["Christmas", "{12-25}, every year", "Change Christmas", "Remove Christmas"]
    #expect(drawn(long, nil) == DrawnDates(noDates: false, entries: [
        ["Birthday", "{03-14}, every year", "Change Birthday", "Remove Birthday"], oldTrip, sam, christmasLong,
    ], form: nil, addDate: true))
    // A birthday with its year: the day field takes days from 1900.
    let birthday = DrawnDateForm(
        title: "Change this date", holidays: [], name: "Birthday", day: "1985-03-14", min: "1900-01-01", yearly: true, error: nil, save: "Save changes"
    )
    #expect(drawn(long, SpecialDateForm(changing: long.specialDates[0])) == DrawnDates(
        noDates: false, entries: [oldTrip, sam, christmasLong], form: birthday, addDate: false
    ))

    // Typed into: ticking "Repeats every year" moves the day field's first day to 1900 at once.
    var typed = SpecialDateForm()
    typed.name = "Trip"
    typed.day = "2027-01-10"
    typed.yearly = true
    #expect(drawn(several, typed).form == DrawnDateForm(
        title: "Add a date", holidays: firstFour, name: "Trip", day: "2027-01-10", min: "1900-01-01", yearly: true, error: nil, save: "Save date"
    ))
}

/// A yearly date's line is its month and day in the leap year 2000, so February 29 has one.
@Test func aYearlyDateIsWrittenAsItsMonthAndDay() {
    var asked: [String] = []
    let leap = SpecialDate(id: 9, name: "Leap", day: "1996-02-29", yearly: true)
    let line = SpecialDateEntry.when(leap, today: today, written: stamp) { day in
        asked.append(day)
        return "Feb 29"
    }
    #expect(line == "Feb 29, every year")
    #expect(asked == ["2000-02-29"])
    // One that does not repeat is written as the road writes a day: this year's with no year.
    let trip = SpecialDate(id: 8, name: "Trip", day: "2026-12-20", yearly: false)
    #expect(SpecialDateEntry.when(trip, today: today, written: stamp, monthDay: monthDay) == "[2026-12-20]")
}

/// A holiday picked only fills the form, and clears what the server said of the last save.
@Test func aHolidayPickedFillsTheForm() throws {
    var form = SpecialDateForm()
    form.name = "Something"
    form.error = "Give the date a name."
    let offered = form.suggestions(today: today, dates: [])
    #expect(offered.count == 4)
    form.pick(offered[2])
    #expect(form.name == "Martin Luther King Jr. Day")
    #expect(form.day == "2027-01-18")
    #expect(!form.yearly)
    #expect(form.error == nil)
    form.pick(offered[0])
    var christmas = SpecialDateForm()
    christmas.name = "Christmas Day"
    christmas.day = "2026-12-25"
    christmas.yearly = true
    #expect(form == christmas)
}

/// `[name, day, yearly, what Save does]`, in Safari's order: the name (`required`), then the day
/// (`required`, `min`, `max`).
private let dateChecks: [(name: String, day: String, yearly: Bool, check: SpecialDateForm.Check)] = [
    ("Beach trip", "2027-01-10", false, .send(SpecialDateBody(name: "Beach trip", day: "2027-01-10", yearly: false))),
    ("Christmas Day", "2026-12-25", true, .send(SpecialDateBody(name: "Christmas Day", day: "2026-12-25", yearly: true))),
    ("", "2027-01-10", false, .missing(.name)),
    ("", "", false, .missing(.name)),
    ("Trip", "", false, .missing(.day)),
    // White space is a name to a browser: sent, and refused by the server ("Give the date a name.").
    ("   ", "2027-01-10", false, .send(SpecialDateBody(name: "   ", day: "2027-01-10", yearly: false))),
    ("Birthday", "1985-03-14", true, .send(SpecialDateBody(name: "Birthday", day: "1985-03-14", yearly: true))),
    ("Birthday", "1900-01-01", true, .send(SpecialDateBody(name: "Birthday", day: "1900-01-01", yearly: true))),
    ("Trip", "2000-01-01", false, .send(SpecialDateBody(name: "Trip", day: "2000-01-01", yearly: false))),
    ("Trip", "2100-12-31", false, .send(SpecialDateBody(name: "Trip", day: "2100-12-31", yearly: false))),
    // A day before 2000 picked while ticked, then unticked.
    ("Birthday", "1985-03-14", false, .refused("Value must be greater than or equal to 2000-01-01")),
    ("Trip", "1999-12-31", false, .refused("Value must be greater than or equal to 2000-01-01")),
    ("Birthday", "1899-12-31", true, .refused("Value must be greater than or equal to 1900-01-01")),
    ("Trip", "2101-01-01", true, .refused("Value must be less than or equal to 2100-12-31")),
]

@Test func aDateIsCheckedAsSafariChecksThePagesForm() {
    for (i, row) in dateChecks.enumerated() {
        var form = SpecialDateForm()
        form.name = row.name
        form.day = row.day
        form.yearly = row.yearly
        #expect(form.check() == row.check, "row \(i)")
    }
}

/// The body is the name as typed, the day and the tick, as `dateFormView` sends them.
@Test func aDateIsSentAsThePageSendsIt() throws {
    let body = SpecialDateBody(name: "Christmas Day", day: "2026-12-25", yearly: true)
    let added = try APIRequest.post("/api/special-dates", json: body)
    #expect(added.method == "POST")
    #expect(String(decoding: try #require(added.body), as: UTF8.self) == #"{"day":"2026-12-25","name":"Christmas Day","yearly":true}"#)
    let changed = try APIRequest.put("/api/special-dates/2", json: SpecialDateBody(name: " Lake <trip> ", day: "2027-01-11", yearly: false))
    #expect(String(decoding: try #require(changed.body), as: UTF8.self) == #"{"day":"2027-01-11","name":" Lake <trip> ","yearly":false}"#)
}

/// The name field keeps at most 60 UTF-16 units, cut at a whole character: an emoji is two.
@Test func theNameIsKeptToSixtyUnits() {
    let sixty = String(repeating: "x", count: 60)
    #expect(SpecialDateForm.limited(sixty) == sixty)
    #expect(SpecialDateForm.limited(sixty + "y") == sixty)
    let emoji = String(repeating: "x", count: 59) + "😀"
    #expect(emoji.utf16.count == 61)
    #expect(SpecialDateForm.limited(emoji) == String(repeating: "x", count: 59))
    let fits = String(repeating: "x", count: 58) + "😀"
    #expect(SpecialDateForm.limited(fits) == fits)
}

// ---- the sizes

/// What a size's entry draws: its headline and whether no smaller size comes, or, with none given, the
/// line asking for one and its button.
private func entry(_ kind: SizeKind, _ answer: WeightsAnswer) -> [String] {
    guard let shown = kind.shown(in: answer) else { return [kind.intro, kind.add] }
    return [shown.headline] + (shown.noneSmaller ? [SizeShown.noneSmallerWords] : [])
}

@Test func theSizesAreShownAsThePageShowsThem() throws {
    let several = try answer(ServerAnswers.weightsSeveral)
    #expect(entry(.waist, several) == ["Give a waist size to see roughly when each smaller pants size should fit.", "Add your waist size"])
    #expect(entry(.shirt, several) == ["Give a shirt size to see roughly when each smaller shirt size should fit.", "Add your shirt size"])
    let long = try answer(ServerAnswers.weightsRoadLong)
    #expect(entry(.waist, long) == ["Pants size 48 at 270 lb. About 44.1 in now."])
    #expect(entry(.shirt, long) == ["Shirt size XL at 277 lb."])
    #expect(entry(.waist, try answer(ServerAnswers.weightsRoadNoGoal)) == ["Pants size 38 at 201 lb. About 37.5 in now."])
    let sizes = try answer(ServerAnswers.weightsSizes)
    #expect(entry(.waist, sizes) == ["Pants size 36.5 at 185.5 lb. About 36.5 in now."])
    #expect(entry(.shirt, sizes) == ["Shirt size XL at 185.5 lb.", "No smaller size comes before your goal weight."])
    let waistOnly = try answer(ServerAnswers.weightsWaist)
    #expect(entry(.shirt, waistOnly) == ["Give a shirt size to see roughly when each smaller shirt size should fit.", "Add your shirt size"])
    let shirtOnly = try answer(ServerAnswers.weightsShirtOnly)
    #expect(entry(.waist, shirtOnly) == ["Give a waist size to see roughly when each smaller pants size should fit.", "Add your waist size"])
    #expect(entry(.shirt, shirtOnly) == ["Shirt size XL at 185.5 lb.", "No smaller size comes before your goal weight."])
    // With no 7-day average, nothing is said of the waist now.
    let noAverage = try answer(ServerAnswers.weightsWaist.replacingOccurrences(of: #""now_in":36.5"#, with: #""now_in":null"#))
    #expect(entry(.waist, noAverage) == ["Pants size 36.5 at 185.5 lb."])
}

/// What a size's form opens with (`open`): the size given and its weight, or no size and the 7-day
/// average, or nothing with no average.
@Test func aSizesFormOpensAsThePagesDoes() throws {
    func opened(_ kind: SizeKind, _ text: String) throws -> [String] {
        let form = SizeForm(kind: kind, answer: try answer(text))
        return [form.size, form.weight]
    }
    #expect(try opened(.waist, ServerAnswers.weightsSeveral) == ["", "185.5"])
    #expect(try opened(.shirt, ServerAnswers.weightsSeveral) == ["", "185.5"])
    #expect(try opened(.waist, ServerAnswers.weightsSizes) == ["36.5", "185.5"])
    #expect(try opened(.shirt, ServerAnswers.weightsSizes) == ["XL", "185.5"])
    #expect(try opened(.waist, ServerAnswers.weightsRoadLong) == ["48", "270"])
    #expect(try opened(.shirt, ServerAnswers.weightsRoadLong) == ["XL", "277"])
    #expect(try opened(.waist, ServerAnswers.weightsNone) == ["", ""])
    #expect(SizeForm(kind: .shirt, answer: try answer(ServerAnswers.weightsNone)).error == nil)
}

/// `[kind, size, weight, what Save does]`: the size field first, then the weight, as Safari checks the
/// page's form. The waist is `min="20" max="100" step="0.5"`; the weight is the top row's field.
private let sizeChecks: [(kind: SizeKind, size: String, weight: String, check: SizeForm.Check)] = [
    (.waist, "36.5", "185.5", .send(.waist(waistIn: 36.5, weightLb: 185.5))),
    (.waist, "36", "250", .send(.waist(waistIn: 36, weightLb: 250))),
    (.waist, "20", "20", .send(.waist(waistIn: 20, weightLb: 20))),
    (.waist, "100", "1500", .send(.waist(waistIn: 100, weightLb: 1500))),
    (.waist, " +36. ", "185.5", .send(.waist(waistIn: 36, weightLb: 185.5))),
    // A lone comma is the decimal point, as in the top row.
    (.waist, "36,5", "185,5", .send(.waist(waistIn: 36.5, weightLb: 185.5))),
    (.waist, "", "185.5", .missing(.size)),
    (.waist, "36.5", "", .missing(.weight)),
    (.waist, "", "", .missing(.size)),
    (.waist, "abc", "185.5", .refused("Enter a number", .size)),
    (.waist, "19.5", "185.5", .refused("Value must be greater than or equal to 20", .size)),
    (.waist, "100.5", "185.5", .refused("Value must be less than or equal to 100", .size)),
    (.waist, "36.3", "185.5", .refused("Enter a valid value", .size)),
    (.waist, "36.5", "15", .refused("Value must be greater than or equal to 20", .weight)),
    (.waist, "36.5", "185.55", .refused("Enter a valid value", .weight)),
    (.waist, "15", "15", .refused("Value must be greater than or equal to 20", .size)),
    (.shirt, "XL", "185.5", .send(.shirt(size: "XL", weightLb: 185.5))),
    (.shirt, "5XL", "300", .send(.shirt(size: "5XL", weightLb: 300))),
    (.shirt, "", "185.5", .refused("Select an item in the list", .size)),
    (.shirt, "", "", .refused("Select an item in the list", .size)),
    (.shirt, "M", "", .missing(.weight)),
    (.shirt, "M", "1500.1", .refused("Value must be less than or equal to 1500", .weight)),
]

@Test func aSizeIsCheckedAsSafariChecksThePagesForm() throws {
    let several = try answer(ServerAnswers.weightsSeveral)
    for (i, row) in sizeChecks.enumerated() {
        var form = SizeForm(kind: row.kind, answer: several)
        form.size = row.size
        form.weight = row.weight
        #expect(form.check() == row.check, "row \(i)")
    }
    #expect(NumberField.waist.tooSmall == "Value must be greater than or equal to 20")
    #expect(NumberField.waist.tooBig == "Value must be less than or equal to 100")
    #expect(NumberField.weight.tooBig == "Value must be less than or equal to 1500")
}

/// The bodies of PUT /api/waist and PUT /api/shirt, as `SIZE_CARDS[key].body` makes them.
@Test func aSizeIsSentAsThePageSendsIt() throws {
    let waist = try APIRequest.put(SizeKind.waist.path, json: SizeBody.waist(waistIn: 36.5, weightLb: 185.5))
    #expect(waist.path == "/api/waist")
    #expect(String(decoding: try #require(waist.body), as: UTF8.self) == #"{"waist_in":36.5,"weight_lb":185.5}"#)
    let shirt = try APIRequest.put(SizeKind.shirt.path, json: SizeBody.shirt(size: "XL", weightLb: 185.5))
    #expect(String(decoding: try #require(shirt.body), as: UTF8.self) == #"{"size":"XL","weight_lb":185.5}"#)
}

// ---- refusals

@Test func aRefusalIsSaidWhereThePageSaysIt() throws {
    #expect(try refusal(400, ServerAnswers.specialDateBlank) == .show("Give the date a name."))
    // Removed meanwhile: the form closes, the words go over the editor, and the dates load again.
    #expect(try refusal(404, ServerAnswers.specialDateGone) == .gone("That date is no longer saved."))
    #expect(try refusal(404, ServerAnswers.specialDateGoneDelete) == .gone("That date is no longer saved."))
    #expect(try refusal(429, ServerAnswers.dateOverLimit) == .show("You have 50 special dates, the most an account can hold. Remove one to add another."))
    #expect(try refusal(400, ServerAnswers.dateNameLong) == .show("A date's name can be at most 60 characters."))
    #expect(try refusal(400, ServerAnswers.dateBefore2000) == .show("That is not a real date from 2000 to 2100."))
    #expect(try refusal(400, ServerAnswers.dateBefore1900) == .show("That is not a real date from 1900 to 2100."))
    #expect(try refusal(400, ServerAnswers.waistTooSmall) == .show("waist_in: Too small: expected number to be >=20"))
    #expect(try refusal(400, ServerAnswers.shirtUnknown).message?.hasPrefix("size: Invalid option") == true)
    #expect(RoadEditRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    #expect(RoadEditRefusal.from(APIError(kind: .notSignedIn, status: 401, message: "Sign in first.")) == .nothing)
    #expect(RoadEditRefusal.from(StaleAnswer()) == .nothing)
    #expect(RoadEditRefusal.from(CancellationError()) == .nothing)
    #expect(RoadEditRefusal.nothing.message == nil)
}

// ---- the US holidays

@Test func theHolidaysAreThePages() {
    #expect(USHolidays.all.map(\.name) == [
        "New Year's Day", "Martin Luther King Jr. Day", "Valentine's Day", "Presidents' Day", "Easter", "Mother's Day",
        "Memorial Day", "Father's Day", "Independence Day", "Labor Day", "Halloween", "Thanksgiving", "Christmas Day",
    ])
    // Every one that moves is said to move, so "Repeats every year" is not ticked for it.
    #expect(USHolidays.all.filter { !$0.sameDate }.map(\.name) == [
        "Martin Luther King Jr. Day", "Presidents' Day", "Easter", "Mother's Day", "Memorial Day", "Father's Day", "Labor Day", "Thanksgiving",
    ])
}

private func holiday(_ name: String) throws -> USHolidays.Holiday {
    try #require(USHolidays.all.first { $0.name == name })
}

/// The `n`th (or with n = -1 the last) `weekday` (0 Sunday) of a month, found by walking its days with
/// Foundation's calendar: a second way to the same answer (`walk` in test/road.test.js).
private func walk(_ y: Int, _ m: Int, _ weekday: Int, _ n: Int) -> String? {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    var days: [String] = []
    for d in 1...31 {
        guard let date = calendar.date(from: DateComponents(year: y, month: m, day: d)) else { continue }
        let parts = calendar.dateComponents([.month, .weekday], from: date)
        if parts.month == m, parts.weekday == weekday + 1 {
            days.append(String(format: "%04d-%02d-%02d", y, m, d))
        }
    }
    if n == -1 { return days.last }
    return days.count >= n ? days[n - 1] : nil
}

/// Easter Sunday by Gauss's method, with its two exceptions: a second way to the same answer.
private func gaussEaster(_ y: Int) -> String {
    let a = y % 19
    let k = y / 100
    let p = (13 + 8 * k) / 25
    let q = k / 4
    let bigM = (15 - p + k - q) % 30
    let bigN = (4 + k - q) % 7
    let d = (19 * a + bigM) % 30
    let e = (2 * (y % 4) + 4 * (y % 7) + 6 * d + bigN) % 7
    if d == 29 && e == 6 { return "\(y)-04-19" }
    if d == 28 && e == 6 && (11 * bigM + 11) % 30 < 19 { return "\(y)-04-18" }
    let day = 22 + d + e
    return day > 31 ? String(format: "%d-04-%02d", y, day - 31) : String(format: "%d-03-%02d", y, day)
}

@Test func theHolidaysThatMoveFallOnTheRightDayInEveryYearFrom2000To2100() throws {
    let mlk = try holiday("Martin Luther King Jr. Day")
    let presidents = try holiday("Presidents' Day")
    let easter = try holiday("Easter")
    let mothers = try holiday("Mother's Day")
    let memorial = try holiday("Memorial Day")
    let fathers = try holiday("Father's Day")
    let labor = try holiday("Labor Day")
    let thanksgiving = try holiday("Thanksgiving")
    for y in 2000...2100 {
        #expect(mlk.day(in: y) == walk(y, 1, 1, 3), "Martin Luther King Jr. Day \(y)")
        #expect(presidents.day(in: y) == walk(y, 2, 1, 3), "Presidents' Day \(y)")
        #expect(easter.day(in: y) == gaussEaster(y), "Easter \(y)")
        #expect(mothers.day(in: y) == walk(y, 5, 0, 2), "Mother's Day \(y)")
        #expect(memorial.day(in: y) == walk(y, 5, 1, -1), "Memorial Day \(y)")
        #expect(fathers.day(in: y) == walk(y, 6, 0, 3), "Father's Day \(y)")
        #expect(labor.day(in: y) == walk(y, 9, 1, 1), "Labor Day \(y)")
        #expect(thanksgiving.day(in: y) == walk(y, 11, 4, 4), "Thanksgiving \(y)")
    }
    // And as the calendar has them.
    #expect(thanksgiving.day(in: 2026) == "2026-11-26")
    #expect(memorial.day(in: 2026) == "2026-05-25")
    #expect(labor.day(in: 2026) == "2026-09-07")
    #expect(memorial.day(in: 2027) == "2027-05-31")
    #expect(mlk.day(in: 2027) == "2027-01-18")
    #expect(presidents.day(in: 2027) == "2027-02-15")
    #expect(mothers.day(in: 2027) == "2027-05-09")
    #expect(fathers.day(in: 2027) == "2027-06-20")
    // Easter from 2026 to 2035, as published.
    #expect((2026...2035).map { easter.day(in: $0) } == [
        "2026-04-05", "2027-03-28", "2028-04-16", "2029-04-01", "2030-04-21",
        "2031-04-13", "2032-03-28", "2033-04-17", "2034-04-09", "2035-03-25",
    ])
}

/// Every holiday's day in every year from 1900 to 2200, as "name|year|day" lines, is the page's: the
/// SHA-256 of the same text from Node running the page's `US_HOLIDAYS` (3,913 lines), with a few lines
/// spelled out so a failure shows where.
@Test func everyHolidaysDayFrom1900To2200IsThePages() {
    var text = ""
    var lines = 0
    for year in 1900...2200 {
        for holiday in USHolidays.all {
            text += "\(holiday.name)|\(year)|\(holiday.day(in: year))\n"
            lines += 1
        }
    }
    #expect(lines == 3913)
    #expect(SHA256Hex.of(text) == "e1150ebe025e31a2a1ead7322a34a04b4d2d1e8e036fb1461c42ac702330ea30")
    #expect(text.hasPrefix("New Year's Day|1900|1900-01-01\nMartin Luther King Jr. Day|1900|1900-01-15\n"))
    #expect(text.hasSuffix("Thanksgiving|2200|2200-11-27\nChristmas Day|2200|2200-12-25\n"))
    for line in ["Easter|1900|1900-04-15", "Thanksgiving|1900|1900-11-22", "Easter|2200|2200-04-06", "Memorial Day|2200|2200-05-26"] {
        #expect(text.contains(line + "\n"), "\(line)")
    }
}

/// Years 0 to 99, which JavaScript's `Date.UTC` reads as 1900 to 1999, and the years round them, as the
/// page has them. No phone's day is in them; this pins the port to the page, oddities and all.
@Test func theFirstYearsAreThePages() {
    for row in oddYears {
        #expect(USHolidays.all.map { $0.day(in: row.year) } == row.days, "year \(row.year)")
    }
}

private func written(_ offered: [HolidaySuggestion]) -> [String] {
    offered.map { "\($0.name)|\($0.day)|\($0.yearly ? "y" : "n")" }
}

@Test func addADateOffersTheNextFourHolidaysFromThePhonesDay() {
    for row in suggestionCases {
        #expect(written(USHolidays.suggestions(today: row.today)) == row.offered, "today \(row.today)")
    }
}

/// A name the person has, whatever its case, is not offered; a count is cut as `slice(0, count)` cuts.
@Test func aHolidayThePersonHasIsNotOffered() {
    for (i, row) in takenCases.enumerated() {
        #expect(written(USHolidays.suggestions(today: row.today, taken: row.taken, count: row.count)) == row.offered, "row \(i)")
    }
    // From test/road.test.js: none the person has, and every one within the year ahead.
    #expect(USHolidays.suggestions(today: "2026-12-06", taken: ["christmas day", "Valentine's Day"]).map(\.name) == [
        "New Year's Day", "Martin Luther King Jr. Day", "Presidents' Day", "Easter",
    ])
    let all = USHolidays.suggestions(today: "2026-12-31", count: USHolidays.all.count)
    #expect(all.count == USHolidays.all.count)
    #expect(all.allSatisfy { $0.day >= "2026-12-31" && $0.day <= "2027-12-31" })
    // A count below zero counts back from the end, as `slice(0, -2)` does.
    #expect(USHolidays.suggestions(today: "2026-12-09", count: -2).count == 11)
    // None while changing a date.
    let changing = SpecialDateForm(changing: SpecialDate(id: 1, name: "Trip", day: "2027-01-10", yearly: false))
    #expect(changing.suggestions(today: today, dates: []).isEmpty)
}

private let suggestionCases: [(today: String, offered: [String])] = [
    ("2026-12-09", ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y"]),
    ("2026-12-06", ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y"]),
    ("2026-11-26", ["Thanksgiving|2026-11-26|n", "Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n"]),
    ("2026-12-31", ["New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n"]),
    ("2027-01-01", ["New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n"]),
    ("2027-01-18", ["Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n"]),
    ("2027-01-19", ["Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n", "Mother's Day|2027-05-09|n"]),
    ("2027-02-14", ["Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n", "Mother's Day|2027-05-09|n"]),
    ("2027-03-28", ["Easter|2027-03-28|n", "Mother's Day|2027-05-09|n", "Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n"]),
    ("2027-03-29", ["Mother's Day|2027-05-09|n", "Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y"]),
    ("2027-05-09", ["Mother's Day|2027-05-09|n", "Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y"]),
    ("2027-05-31", ["Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y", "Labor Day|2027-09-06|n"]),
    ("2027-06-20", ["Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y", "Labor Day|2027-09-06|n", "Halloween|2027-10-31|y"]),
    ("2027-07-04", ["Independence Day|2027-07-04|y", "Labor Day|2027-09-06|n", "Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n"]),
    ("2027-07-05", ["Labor Day|2027-09-06|n", "Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n", "Christmas Day|2027-12-25|y"]),
    ("2027-09-06", ["Labor Day|2027-09-06|n", "Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n", "Christmas Day|2027-12-25|y"]),
    ("2027-10-31", ["Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n", "Christmas Day|2027-12-25|y", "New Year's Day|2028-01-01|y"]),
    ("2027-11-01", ["Thanksgiving|2027-11-25|n", "Christmas Day|2027-12-25|y", "New Year's Day|2028-01-01|y", "Martin Luther King Jr. Day|2028-01-17|n"]),
    ("2027-11-25", ["Thanksgiving|2027-11-25|n", "Christmas Day|2027-12-25|y", "New Year's Day|2028-01-01|y", "Martin Luther King Jr. Day|2028-01-17|n"]),
    ("2027-11-26", ["Christmas Day|2027-12-25|y", "New Year's Day|2028-01-01|y", "Martin Luther King Jr. Day|2028-01-17|n", "Valentine's Day|2028-02-14|y"]),
    ("2027-12-25", ["Christmas Day|2027-12-25|y", "New Year's Day|2028-01-01|y", "Martin Luther King Jr. Day|2028-01-17|n", "Valentine's Day|2028-02-14|y"]),
    ("2027-12-26", ["New Year's Day|2028-01-01|y", "Martin Luther King Jr. Day|2028-01-17|n", "Valentine's Day|2028-02-14|y", "Presidents' Day|2028-02-21|n"]),
    ("2000-01-01", ["New Year's Day|2000-01-01|y", "Martin Luther King Jr. Day|2000-01-17|n", "Valentine's Day|2000-02-14|y", "Presidents' Day|2000-02-21|n"]),
    ("2024-02-29", ["Easter|2024-03-31|n", "Mother's Day|2024-05-12|n", "Memorial Day|2024-05-27|n", "Father's Day|2024-06-16|n"]),
    ("2038-04-25", ["Easter|2038-04-25|n", "Mother's Day|2038-05-09|n", "Memorial Day|2038-05-31|n", "Father's Day|2038-06-20|n"]),
    ("2099-12-31", ["New Year's Day|2100-01-01|y", "Martin Luther King Jr. Day|2100-01-18|n", "Valentine's Day|2100-02-14|y", "Presidents' Day|2100-02-15|n"]),
    ("2100-12-31", ["New Year's Day|2101-01-01|y", "Martin Luther King Jr. Day|2101-01-17|n", "Valentine's Day|2101-02-14|y", "Presidents' Day|2101-02-21|n"]),
]

private let takenCases: [(today: String, taken: [String], count: Int, offered: [String])] = [
    ("2026-12-09", ["christmas day","NEW YEAR'S DAY"], 4, ["Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n"]),
    ("2026-12-09", ["Christmas"], 4, ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y"]),
    ("2026-12-09", [], 2, ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y"]),
    ("2026-12-09", [], 13, ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n", "Mother's Day|2027-05-09|n", "Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y", "Labor Day|2027-09-06|n", "Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n"]),
    ("2026-12-09", [], 20, ["Christmas Day|2026-12-25|y", "New Year's Day|2027-01-01|y", "Martin Luther King Jr. Day|2027-01-18|n", "Valentine's Day|2027-02-14|y", "Presidents' Day|2027-02-15|n", "Easter|2027-03-28|n", "Mother's Day|2027-05-09|n", "Memorial Day|2027-05-31|n", "Father's Day|2027-06-20|n", "Independence Day|2027-07-04|y", "Labor Day|2027-09-06|n", "Halloween|2027-10-31|y", "Thanksgiving|2027-11-25|n"]),
    ("2026-12-09", [], 0, []),
]

private let oddYears: [(year: Int, days: [String])] = [
    (0, ["0000-01-01", "0000-01-15", "0000-02-14", "0000-02-19", "0000-04-09", "0000-05-13", "0000-05-28", "0000-06-17", "0000-07-04", "0000-09-03", "0000-10-31", "0000-11-22", "0000-12-25"]),
    (1, ["0001-01-01", "0001-01-21", "0001-02-14", "0001-02-18", "0001-04-01", "0001-05-12", "0001-05-27", "0001-06-16", "0001-07-04", "0001-09-02", "0001-10-31", "0001-11-28", "0001-12-25"]),
    (50, ["0050-01-01", "0050-01-16", "0050-02-14", "0050-02-20", "0050-03-27", "0050-05-14", "0050-05-29", "0050-06-18", "0050-07-04", "0050-09-04", "0050-10-31", "0050-11-23", "0050-12-25"]),
    (99, ["0099-01-01", "0099-01-18", "0099-02-14", "0099-02-15", "0099-03-29", "0099-05-09", "0099-05-31", "0099-06-20", "0099-07-04", "0099-09-06", "0099-10-31", "0099-11-25", "0099-12-25"]),
    (100, ["0100-01-01", "0100-01-18", "0100-02-14", "0100-02-15", "0100-04-18", "0100-05-09", "0100-05-31", "0100-06-20", "0100-07-04", "0100-09-06", "0100-10-31", "0100-11-25", "0100-12-25"]),
    (101, ["0101-01-01", "0101-01-17", "0101-02-14", "0101-02-21", "0101-04-03", "0101-05-08", "0101-05-30", "0101-06-19", "0101-07-04", "0101-09-05", "0101-10-31", "0101-11-24", "0101-12-25"]),
]
