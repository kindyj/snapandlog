import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// Today and the meal editor: the day's answer read as the server sends it (MealAnswers.swift), the
// summary card's arithmetic (`viewToday` and `proteinLine` in public/app.js), and the editor's draft and
// the body Save sends (`viewMeal`). The website has no unit tests for these, so every row here is read
// from the page's code.

private func day(_ text: String) throws -> DayAnswer {
    try JSONDecoder().decode(DayAnswer.self, from: Data(text.utf8))
}

/// The text a body is sent as, keys in order (`APIRequest`'s encoder).
private func sent(_ body: MealBody) throws -> String {
    String(decoding: try #require(try APIRequest.put("/api/meals/2", json: body).body), as: UTF8.self)
}

/// A meal of one food with these calories, for the summary's edges.
private func meal(calories: Double, protein: Double = 0) -> Meal {
    Meal(
        id: 1, day: "2026-12-08", title: "Toast", note: "", source: .manual, slot: "breakfast", thumbV: nil, hasThumb: false,
        items: [MealItem(name: "Toast", portion: "", grams: nil, calories: calories, proteinG: protein, carbsG: nil, fatG: nil)]
    )
}

private func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }

// ---- the day's answer

@Test func aDayIsReadAsTheServerSendsIt() throws {
    let under = try day(ServerAnswers.dayUnder)
    #expect(under.day == "2026-12-08")
    #expect(under.calorieGoal == 2000)
    #expect(under.proteinGoalG == 120)
    #expect(under.proteinGoalOwn)
    #expect(under.plan == nil)
    #expect(!under.storageFull)
    #expect(under.backupWarning == nil && under.aiWarning == nil && under.storageWarning == nil && under.budgetWarning == nil)
    #expect(under.meals.map(\.id) == [1, 2, 3])
    #expect(under.meals.map(\.slot) == ["breakfast", "lunch", "snack"])

    let lunch = under.meals[1]
    #expect(lunch.title == "Turkey sandwich and an apple")
    #expect(lunch.note == "Mustard, no mayo")
    #expect(lunch.source == .photo)
    #expect(lunch.thumbV == "qdrMrs1o5EbXYHDM")
    #expect(lunch.hasThumb)
    #expect(lunch.items.map(\.name) == ["Whole wheat bread", "Turkey breast", "Swiss cheese", "Apple"])
    #expect(lunch.items[2] == MealItem(name: "Swiss cheese", portion: "1 slice", grams: 28, calories: 106, proteinG: 7.5, carbsG: 0.4, fatG: 8))
    #expect(lunch.calories == 451)
    #expect(under.meals[0].source == .manual && under.meals[0].thumbV == nil && !under.meals[0].hasThumb)

    #expect(try day(ServerAnswers.dayEmpty).meals.isEmpty)
}

@Test func anEntryFromBeforeThePartsOfTheDayGoesUnderEarlierEntries() throws {
    let over = try day(ServerAnswers.dayOver)
    #expect(over.meals.last?.slot == nil)
    let groups = Slots.groupBySlot(over.meals, slot: \.slot, calories: \.calories)
    #expect(groups.map(\.label) == ["Breakfast", "Lunch", "Dinner", "Snacks", "Earlier entries"])
    #expect(groups.map(\.calories) == [676, 1077, 900, 0, 60])
    #expect(groups.map { $0.meals.map(\.id) } == [[4], [5], [6], [], [7]])
}

@Test func aCalculatedPlanIsRead() throws {
    let planned = try day(ServerAnswers.dayPlan)
    #expect(planned.calorieGoal == 1600)
    #expect(planned.proteinGoalG == 140)
    #expect(!planned.proteinGoalOwn)
    let plan = try #require(planned.plan)
    #expect(plan.calorieGoal == 1600)
    #expect(!plan.floored)
    #expect(plan.tdee == 1956)
    #expect(plan.deficit == 400)
    #expect(plan.adjustment == 0)
    #expect(plan.weightLb == 160.2)
    #expect(plan.goalWeightLb == 159.4)
    #expect(!plan.reachedGoal)
}

@Test func onlySomeoneWhoIsNotAnAdminIsToldTheDatabaseIsFull() throws {
    let full = try day(ServerAnswers.dayFull)
    #expect(full.storageFull)
    #expect(full.showsStorageFullNotice)
    let admin = try day(ServerAnswers.dayFullAdmin)
    #expect(admin.storageFull)
    #expect(admin.storageWarning?.hasPrefix("The database is at its limit") == true)
    #expect(!admin.showsStorageFullNotice, "an admin is told by the warning instead")
    #expect(try !day(ServerAnswers.dayUnder).showsStorageFullNotice)
    #expect(DayAnswer.storageFullNotice.hasPrefix("Snap and Log has run out of storage space, so new meals"))
}

@Test func aSourceTheAppDoesNotKnowIsKept() throws {
    let text = ServerAnswers.dayEmpty.replacingOccurrences(
        of: #""meals":[]"#,
        with: #""meals":[{"id":9,"day":"2026-12-08","title":"Soup","note":"","source":"barcode","slot":"teatime","thumb_v":null,"has_thumb":false,"items":[{"name":"Soup","portion":"","grams":null,"calories":null,"protein_g":null,"carbs_g":null,"fat_g":null}]}]"#
    )
    let soup = try #require(try day(text).meals.first)
    #expect(soup.source.rawValue == "barcode")
    #expect(soup.slot == "teatime")
    #expect(soup.items[0].grams == nil && soup.items[0].calories == nil)
    #expect(soup.calories == 0)
    #expect(Slots.groupBySlot([soup], slot: \.slot, calories: \.calories).last?.label == "Earlier entries")
}

@Test func aSaveIsAnsweredWithTheMealAndThePhotosTakenOff() throws {
    let saved = try JSONDecoder().decode(MealSaved.self, from: Data(ServerAnswers.mealSaved.utf8))
    #expect(saved == MealSaved(id: 2, photosRemoved: 0))
    #expect(saved.notice == nil)
    #expect(MealSaved(id: 2, photosRemoved: 1).notice == "Your account's room for photos is full, so the photo from your oldest meal was removed. The meals themselves are kept.")
    #expect(MealSaved(id: 2, photosRemoved: 3).notice == "Your account's room for photos is full, so the photos from your 3 oldest meals were removed. The meals themselves are kept.")
}

@Test func eachRefusalSaysWhatTheServerSaid() {
    let cases: [(status: Int, body: String, kind: APIError.Kind, message: String)] = [
        (400, ServerAnswers.noFood, .refused, "items: Too small: expected array to have >=1 items"),
        (400, ServerAnswers.titleTooLong, .refused, "title: Too big: expected string to have <=120 characters"),
        (404, ServerAnswers.mealNotFound, .refused, "Meal not found."),
        (413, ServerAnswers.tooLarge, .tooLarge, "That request is too large."),
        (429, ServerAnswers.dayOfMealsFull, .tooMany, "A day can hold 1 meals, and this day is full."),
        (507, ServerAnswers.editFull, .storageFull, "Snap and Log has run out of storage space, and this change would make the meal bigger. Save it with no more text, no more foods and no bigger photo than it had."),
        (507, ServerAnswers.newMealFull, .storageFull, "Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."),
        // Cloudflare's own page for a body too large: no JSON, so the page's words for the status.
        (413, "<html><body>413 Request Entity Too Large</body></html>", .tooLarge, "Request failed (413)."),
    ]
    for row in cases {
        let error = APIError.from(status: row.status, body: Data(row.body.utf8), retryAfter: nil)
        #expect(error?.kind == row.kind, "\(row.status) \(row.body)")
        #expect(error?.message == row.message, "\(row.status) \(row.body)")
    }
}

// ---- the summary card

@Test func aDayUnderItsGoal() throws {
    let under = try day(ServerAnswers.dayUnder)
    let summary = DaySummary(meals: under.meals, goal: under.calorieGoal)
    #expect(summary.calories == 804)
    #expect(summary.left == 1196)
    #expect(!summary.isOver)
    #expect(summary.leftOrOver == 1196)
    #expect(close(summary.barFraction, 0.402))
    // 60.5 g of protein: Math.round takes a half up.
    #expect(summary.protein == 61)
    #expect(summary.carbs == 105)
    #expect(summary.fat == 18)

    let protein = try #require(summary.proteinLine(goal: under.proteinGoalG))
    #expect(protein.left == 59)
    #expect(!protein.isOver)
    #expect(protein.leftOrOver == 59)
    #expect(close(protein.barFraction, 60.5 / 120))
}

@Test func aDayOverItsGoal() throws {
    let over = try day(ServerAnswers.dayOver)
    let summary = DaySummary(meals: over.meals, goal: over.calorieGoal)
    #expect(summary.calories == 2713)
    #expect(summary.isOver)
    #expect(summary.leftOrOver == 713)
    #expect(summary.barFraction == 1)
    #expect([summary.protein, summary.carbs, summary.fat] == [114, 331, 101])
    let protein = try #require(summary.proteinLine(goal: 100))
    #expect(protein.isOver)
    #expect(protein.leftOrOver == 14)
    #expect(protein.barFraction == 1)
}

@Test func anEmptyDayAndNoProteinGoal() throws {
    let empty = try day(ServerAnswers.dayEmpty)
    let summary = DaySummary(meals: empty.meals, goal: empty.calorieGoal)
    #expect(summary.calories == 0)
    #expect(summary.left == 2000)
    #expect(summary.leftOrOver == 2000)
    #expect(summary.barFraction == 0)
    #expect(summary.proteinLine(goal: nil) == nil)
    #expect(summary.proteinLine(goal: 120)?.left == 120)
}

// ---- not in the JavaScript tests (there are none for these)

@Test func underOrOverByLessThanAHalfSaysZero() {
    // `round(left)`: 0.4 under is "0 left"; 0.4 over is still over, and says "0 over".
    let under = DaySummary(meals: [meal(calories: 1999.6)], goal: 2000)
    #expect(!under.isOver && under.leftOrOver == 0)
    let over = DaySummary(meals: [meal(calories: 2000.4)], goal: 2000)
    #expect(over.isOver && over.leftOrOver == 0)
    // The big number rounds a half up.
    #expect(DaySummary(meals: [meal(calories: 1.5)], goal: 2000).calories == 2)
    // The protein line rounds what was eaten before it subtracts.
    let protein = DaySummary(meals: [meal(calories: 0, protein: 119.5)], goal: 2000).proteinLine(goal: 120)
    #expect(protein?.left == 0 && protein?.isOver == false)
}

@Test func whichDayTodayShowsOnComingBack() {
    // Left on today, and back the next morning: the new today.
    #expect(TodayDay.onReturn(shown: "2026-12-08", todayBefore: "2026-12-08", todayNow: "2026-12-09") == "2026-12-09")
    // Left on an earlier day: it stays there.
    #expect(TodayDay.onReturn(shown: "2026-12-05", todayBefore: "2026-12-08", todayNow: "2026-12-09") == "2026-12-05")
    // Back on the same day: nothing changes.
    #expect(TodayDay.onReturn(shown: "2026-12-08", todayBefore: "2026-12-08", todayNow: "2026-12-08") == "2026-12-08")
}

@Test func todayAndYesterdayAreNamed() {
    #expect(TodayDay.name(of: "2026-12-08", today: "2026-12-08") == "Today")
    #expect(TodayDay.name(of: "2026-12-07", today: "2026-12-08") == "Yesterday")
    #expect(TodayDay.name(of: "2026-12-06", today: "2026-12-08") == nil)
    #expect(TodayDay.name(of: "2026-12-31", today: "2027-01-01") == "Yesterday")
}

// A meal tapped while the day shown may be out of date (the review of #326: a tap dropped after two
// quick returns, and a tap that replaced the Log screen).

@Test func aTapOnAFreshDayOpensAtOnce() {
    var today = TodayFreshness()
    #expect(today.isFresh)
    // Each mutating call is made outside `#expect`, which cannot hold one.
    let opens = today.tapped(2)
    #expect(opens)
    let next = today.answered(asked: today.asked, onToday: true)
    #expect(next == .nothing)
}

@Test func aTapAfterAReturnOpensOnceTheDayIsLoadedAgain() {
    var today = TodayFreshness()
    today.cameBack()
    let asked = today.asked
    let opens = today.tapped(2)
    #expect(!opens)
    #expect(today.waiting == 2)
    let first = today.answered(asked: asked, onToday: true)
    #expect(first == .open(2))
    // Once: a later answer opens nothing.
    let second = today.answered(asked: today.asked, onToday: true)
    #expect(second == .nothing)
    let again = today.tapped(2)
    #expect(again, "fresh again: a tap opens at once")
}

@Test func twoQuickReturnsLoadAgainAndTheWaitingTapStillOpens() {
    var today = TodayFreshness()
    today.cameBack()
    let first = today.asked
    // Back again before the first load is answered; the screen asks for no second load while one is out.
    today.cameBack()
    let opens = today.tapped(2)
    #expect(!opens)
    // The first answer was asked for before the second return: not fresh, so Today asks again, and the
    // tap keeps waiting.
    let afterFirst = today.answered(asked: first, onToday: true)
    #expect(afterFirst == .loadAgain)
    #expect(today.waiting == 2)
    let afterSecond = today.answered(asked: today.asked, onToday: true)
    #expect(afterSecond == .open(2))
    let afterThird = today.answered(asked: today.asked, onToday: true)
    #expect(afterThird == .nothing)
}

@Test func aLoadAskedForBeforeAReturnDoesNotMakeTheDayFresh() {
    var today = TodayFreshness()
    let before = today.asked
    today.cameBack()
    let stale = today.answered(asked: before, onToday: true)
    #expect(stale == .loadAgain)
    #expect(!today.isFresh)
    let fresh = today.answered(asked: today.asked, onToday: true)
    #expect(fresh == .nothing)
    #expect(today.isFresh)
}

@Test func aWaitingTapOpensNothingOnceTodayIsCoveredOrLeft() {
    // The Log screen opened, or another tab shown, before the answer came.
    var covered = TodayFreshness()
    covered.cameBack()
    let opens = covered.tapped(2)
    #expect(!opens)
    let whileCovered = covered.answered(asked: covered.asked, onToday: false)
    #expect(whileCovered == .nothing)
    #expect(covered.waiting == nil)
    let later = covered.answered(asked: covered.asked, onToday: true)
    #expect(later == .nothing, "the tap is gone, not kept for later")

    // "Log a food", another day, or a failed load forgets the tap.
    var forgotten = TodayFreshness()
    forgotten.cameBack()
    let waits = forgotten.tapped(2)
    #expect(!waits)
    forgotten.forgetTap()
    let answered = forgotten.answered(asked: forgotten.asked, onToday: true)
    #expect(answered == .nothing)
}

@Test func theLastTapIsTheOneThatWaits() {
    var today = TodayFreshness()
    today.cameBack()
    let first = today.tapped(2)
    let second = today.tapped(3)
    #expect(!first && !second)
    let next = today.answered(asked: today.asked, onToday: true)
    #expect(next == .open(3))
}

// ---- the editor's draft

@Test func aSavedMealOpensAsItWasSaved() throws {
    let lunch = try day(ServerAnswers.dayUnder).meals[1]
    let draft = MealDraft(editing: lunch)
    #expect(draft.id == 2)
    #expect(draft.day == "2026-12-08")
    #expect(draft.source == .photo)
    #expect(draft.title == "Turkey sandwich and an apple")
    #expect(draft.note == "Mustard, no mayo")
    #expect(draft.slot == "lunch")
    #expect(draft.photo == .keep)
    #expect(draft.thumbV == "qdrMrs1o5EbXYHDM")
    #expect(draft.ai == nil)
    #expect(draft.heading == "Edit meal")
    #expect(draft.saveLabel == "Save changes")
    #expect(draft.noteLabel == "Note")
    #expect(!draft.canAskAgain)
    let cheese = draft.items[2]
    #expect([cheese.name, cheese.portion, cheese.grams, cheese.calories, cheese.protein, cheese.carbs, cheese.fat]
        == ["Swiss cheese", "1 slice", "28", "106", "7.5", "0.4", "8"])
    #expect(draft.totalsLine == "451 kcal · P 34 g · C 55 g · F 11 g")
    #expect(draft.weightNote == "")
}

@Test func aFoodWithNoNumbersOpensWithEmptyFields() {
    let item = MealDraft.Item(saved: MealItem(name: "Soup", portion: "", grams: nil, calories: nil, proteinG: nil, carbsG: nil, fatG: nil))
    #expect([item.grams, item.calories, item.protein, item.carbs, item.fat] == ["", "", "", "", ""])
    let read = item.numbers
    #expect([read.grams, read.calories, read.proteinG, read.carbsG, read.fatG] == [0, 0, 0, 0, 0])
}

@Test func anUnchangedEditSendsTheMealAsItWas() throws {
    let lunch = try day(ServerAnswers.dayUnder).meals[1]
    let body = try #require(MealDraft(editing: lunch).body())
    // No thumb: the photo is left as it is. Every key the server reads, as it spells it.
    #expect(try sent(body) == #"{"day":"2026-12-08","items":[{"calories":160,"carbs_g":28,"fat_g":2,"grams":64,"name":"Whole wheat bread","portion":"2 slices","protein_g":8},{"calories":90,"carbs_g":2,"fat_g":1,"grams":85,"name":"Turkey breast","portion":"3 oz","protein_g":18},{"calories":106,"carbs_g":0.4,"fat_g":8,"grams":28,"name":"Swiss cheese","portion":"1 slice","protein_g":7.5},{"calories":95,"carbs_g":25,"fat_g":0.3,"grams":182,"name":"Apple","portion":"1 medium","protein_g":0.5}],"note":"Mustard, no mayo","slot":"lunch","source":"photo","title":"Turkey sandwich and an apple"}"#)
}

@Test func whatIsTypedIsSentAsThePageSendsIt() throws {
    let lunch = try day(ServerAnswers.dayUnder).meals[1]
    var draft = MealDraft(editing: lunch)
    draft.title = "  Turkey and Swiss on wheat "
    draft.items[0].calories = "170"
    draft.items[0].grams = ""
    draft.items[1].grams = "0"
    draft.items[2].protein = "7,5"
    draft.items[3].fat = "-0"
    let body = try #require(draft.body())
    #expect(body.title == "Turkey and Swiss on wheat")
    #expect(body.items[0].calories == 170)
    #expect(body.items[0].grams == nil, "an empty weight is null")
    #expect(body.items[1].grams == nil, "so is a weight of 0")
    #expect(body.items[2].proteinG == 7.5, "a comma for the decimal point, as the iPhone's keyboard types it")
    let text = try sent(body)
    #expect(text.contains(#""grams":null,"name":"Whole wheat bread""#))
    #expect(text.contains(#""fat_g":0,"grams":182"#), "-0 is written 0, as JSON.stringify writes it")
    #expect(!text.contains(":-0"))
}

@Test func aFoodWithNoNameIsNotSentAndNoneNamedSendsNothing() throws {
    var draft = MealDraft(editing: try day(ServerAnswers.dayUnder).meals[1])
    draft.title = ""
    draft.items[0].name = "   "
    draft.addFood()
    let body = try #require(draft.body())
    #expect(body.items.map(\.name) == ["Turkey breast", "Swiss cheese", "Apple"])
    #expect(body.title == "Turkey breast", "no title: the first food sent names the meal")

    for index in draft.items.indices { draft.items[index].name = "" }
    #expect(draft.body() == nil)
    #expect(MealDraft.needsAFood == "Add at least one food with a name.")
}

@Test func theTitleFromAFoodIsItsNameAsTyped() throws {
    var draft = MealDraft(editing: try day(ServerAnswers.dayUnder).meals[2])
    draft.title = " "
    draft.items[0].name = " Yogurt "
    // `items[0].name`, not trimmed: the server trims it.
    #expect(draft.body()?.title == " Yogurt ")
}

@Test func addingAndRemovingFoods() throws {
    var draft = MealDraft(editing: try day(ServerAnswers.dayUnder).meals[2])
    draft.addFood()
    #expect(draft.items.count == 2)
    let blank = draft.items[1]
    #expect([blank.name, blank.portion, blank.grams, blank.calories, blank.protein, blank.carbs, blank.fat] == ["", "", "", "0", "0", "0", "0"])
    draft.removeFood(id: draft.items[0].id)
    draft.removeFood(id: draft.items[0].id)
    // The last one gone, a blank one takes its place.
    #expect(draft.items.count == 1)
    #expect(draft.items[0].name == "" && draft.items[0].id != blank.id)
    #expect(draft.totalsLine == "0 kcal · P 0 g · C 0 g · F 0 g")
}

@Test func aNumberFieldIsReadAsThePageReadsIt() {
    let cases: [(text: String, value: Double)] = [
        ("150", 150), ("0.4", 0.4), (".5", 0.5), ("", 0), ("  7 ", 7), ("1e3", 1000), ("-5", 0), ("abc", 0),
        ("Infinity", 0),
        // A lone comma is the decimal point, as the iPhone's keyboard types it in some regions.
        ("12,5", 12.5), (",5", 0.5),
        // Anything else with a comma is not a number, as `Number` reads it.
        ("1,5,0", 0), ("1.5,2", 0),
    ]
    for row in cases {
        #expect(MealDraft.number(row.text) == row.value, "\(row.text)")
    }
}

@Test func aNewMealIsPostedWithItsPhotoAndItsPart() throws {
    let item = MealDraft.Item(name: "Toast", portion: "1 slice", grams: "30", calories: "80", protein: "3", carbs: "15", fat: "1")
    let none = MealDraft(id: nil, day: "2026-12-08", source: .manual, title: "", note: "", slot: "breakfast", items: [item], photo: .none)
    #expect(none.heading == "New meal")
    #expect(none.saveLabel == "Save meal")
    #expect(try sent(try #require(none.body())) == #"{"day":"2026-12-08","items":[{"calories":80,"carbs_g":15,"fat_g":1,"grams":30,"name":"Toast","portion":"1 slice","protein_g":3}],"note":"","slot":"breakfast","source":"manual","thumb":null,"title":"Toast"}"#)

    var photo = none
    photo.photo = .jpeg("data:image/jpeg;base64,/9j/")
    photo.source = .photo
    photo.ai = MealDraft.AINote(isFood: true, confidence: "medium", notes: "One slice.")
    photo.weightG = 60
    #expect(photo.heading == "Check the estimate")
    #expect(photo.canAskAgain)
    #expect(photo.noteLabel == "What you told the AI (change it and ask again if the estimate is off)")
    #expect(photo.weightNote == "You gave 60 g, and the foods below add up to 30 g. The AI's numbers are as it gave them; change the weights if they are off.")
    #expect(try sent(try #require(photo.body())).contains(#""source":"photo","thumb":"data:image/jpeg;base64,/9j/","title":"Toast""#))

    var again = none
    again.thumbFrom = 4
    #expect(try sent(try #require(again.body())).contains(#""thumb":null,"thumb_from":4,"title":"Toast""#))
}

@Test func anOldEntryWithNoPartOfTheDayIsSentWithoutOne() throws {
    let coffee = try day(ServerAnswers.dayOver).meals[3]
    let draft = MealDraft(editing: coffee)
    #expect(draft.slot == nil)
    #expect(try !sent(try #require(draft.body())).contains("slot"))
}

// ---- leaving the editor without saving (not on the website, whose Back asks nothing)

@Test func anUnsavedEstimateAlwaysAsksBeforeItIsDiscarded() {
    let item = MealDraft.Item(name: "Toast", portion: "1 slice", grams: "30", calories: "80", protein: "3", carbs: "15", fat: "1")
    let estimate = MealDraft(
        id: nil, day: "2026-12-08", source: .photo, title: "Toast", note: "toast", slot: "breakfast", items: [item],
        photo: .jpeg("data:image/jpeg;base64,/9j/"), ai: MealDraft.AINote(isFood: true, confidence: "high", notes: "One slice.")
    )
    // As it came from the AI: the estimate itself is what would be lost.
    #expect(estimate.discardQuestion(opened: estimate) == "Discard this estimate?")
    var changed = estimate
    changed.title = "Rye toast"
    #expect(changed.discardQuestion(opened: estimate) == "Discard this estimate?")
    // The AI did not see food: still an estimate, and still a use spent.
    var noFood = estimate
    noFood.ai = MealDraft.AINote(isFood: false, confidence: "low", notes: "No food.")
    #expect(noFood.discardQuestion(opened: noFood) == "Discard this estimate?")
}

@Test func aNewMealFromNumbersAsksOnlyOnceSomethingIsTyped() {
    let opened = MealDraft.numbers(day: "2026-12-08", slot: "snack", note: "half a banana")
    #expect(opened.discardQuestion(opened: opened) == nil, "nothing typed: Back leaves at once")

    var named = opened
    named.items[0].name = "Banana"
    #expect(named.discardQuestion(opened: opened) == "Discard this meal?")
    var counted = opened
    counted.items[0].calories = "105"
    #expect(counted.discardQuestion(opened: opened) == "Discard this meal?")
    var moved = opened
    moved.slot = "lunch"
    #expect(moved.discardQuestion(opened: opened) == "Discard this meal?")

    // A food added and removed again leaves it as it opened.
    var addedAndRemoved = opened
    addedAndRemoved.addFood()
    addedAndRemoved.removeFood(id: addedAndRemoved.items[1].id)
    #expect(addedAndRemoved.discardQuestion(opened: opened) == nil)
}

@Test func aSavedMealAsksOnlyWithChangesNotSaved() throws {
    let opened = MealDraft(editing: try day(ServerAnswers.dayUnder).meals[1])
    #expect(opened.discardQuestion(opened: opened) == nil, "no edits: Back leaves at once")

    var renamed = opened
    renamed.title = "Turkey and Swiss on wheat"
    #expect(renamed.discardQuestion(opened: opened) == "Discard your changes?")
    var noted = opened
    noted.note += " "
    #expect(noted.discardQuestion(opened: opened) == "Discard your changes?")
    var retyped = opened
    retyped.items[2].calories = "106.0"
    #expect(retyped.discardQuestion(opened: opened) == "Discard your changes?", "the number as typed, not as read")
    var removed = opened
    removed.removeFood(id: removed.items[3].id)
    #expect(removed.discardQuestion(opened: opened) == "Discard your changes?")

    // Changed and changed back: nothing to lose.
    var undone = renamed
    undone.title = opened.title
    #expect(undone.discardQuestion(opened: opened) == nil)
}
