import Foundation
import SnapLogCore
import Testing

// "Use up what's left" around the split: the lookup, the recent lookups, a scanned product and a label
// (`UseUpDraft`, `RecentLookups`). The answers are the server's own (LookupAnswers.swift). The numbers are
// the page's: `showProduct`, `foundFromLookup` and the pins block of public/app.js run in Node on them.

private func lookup(_ body: String) throws -> LookupAnswer {
    try JSONDecoder().decode(LookupAnswer.self, from: Data(body.utf8))
}

private func listed(_ body: String) throws -> LookupsAnswer {
    try JSONDecoder().decode(LookupsAnswer.self, from: Data(body.utf8))
}

private func sent(_ body: some Encodable) throws -> String {
    String(decoding: try #require(try APIRequest.post("/api/meals", json: body).body), as: UTF8.self)
}

/// A draft with the list loaded and then a lookup answered.
private func draft(_ calories: Double, _ answer: String, lookups: String = ServerAnswers.lookupsNone) throws -> UseUpDraft {
    var d = UseUpDraft(calories: calories, slot: "lunch")
    let loaded = d.lookups.loaded(try listed(lookups), asked: 0)
    #expect(loaded)
    let refused = d.show(try lookup(answer))
    #expect(refused == nil)
    return d
}

private func grams(_ d: UseUpDraft) -> [String] { (d.several?.foods.indices).map { $0.map { d.grams($0) } } ?? [] }

private func jar(
    name: String = "Creamy Peanut Butter", kcal: Double = 588, servingG: Double? = 32, servingText: String = "2 tbsp (32 g)",
    unit: String = "g", source: String = "off", barcode: String? = "0051500255162", mine: Bool = false, guess: ServingGuess? = nil
) -> Product {
    Product(
        barcode: barcode, name: name, brand: "Jif", kcal100g: kcal, protein100g: 22, carbs100g: 22, fat100g: 50, servingG: servingG,
        servingText: servingText, unit: unit, source: source, mine: mine, servingGuess: guess
    )
}

// ---- a lookup

@Test func aLookupOfOneFoodStartsAtItsCaloriesInAHundredGrams() throws {
    let d = try draft(500, ServerAnswers.lookupOne)
    let one = try #require(d.one)
    #expect(d.several == nil)
    #expect([one.name, one.kcal, one.grams] == ["Peanut butter", "588", "100"])
    #expect([one.protein, one.carbs, one.fat, one.unitG] == [25, 20, 50, 16])
    #expect(one.unitPlural == "tablespoons" && one.unitOne == "")
    #expect(d.found?.notes == "Smooth, salted peanut butter." && d.found?.credit == nil)
    #expect(d.lookupID == 5 && d.reused == nil && d.reusedLine == nil)
    #expect(one.answer(kcalToUse: d.kcal)?.grams == 85)
    #expect(d.food == "", "a lookup changes the text typed")
}

@Test func theSliderOpensWhereTheGramsShownPutIt() throws {
    // Not at 500, the middle, and not at the 300 of the shares, but where 115 g and 49 g do.
    var d = try draft(500, ServerAnswers.lookupTwo)
    #expect(grams(d) == ["115", "49"])
    #expect(d.thumb == 299)
    #expect(try draft(2000, ServerAnswers.lookupTwo).thumb == 300)
    // Moved, it stays where it was put, and another lookup starts it again.
    d.slide(to: 712.4)
    #expect(d.thumb == 712)
    _ = d.show(try lookup(ServerAnswers.lookupTwo))
    #expect(d.thumb == 299)
}

@Test func aFieldWritingBackWhatItShowsHoldsNothing() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    let opened = d
    // What a text field does when it gains the cursor, loses it, or its text is changed under it.
    d.typeGrams(0, "115")
    d.typeGrams(1, "49")
    d.leaveGrams()
    #expect(d == opened)
    #expect(d.several?.pins == [:])

    // The person's own edit holds that food, and the other follows, its field's write-back changing nothing.
    d.typeGrams(1, "50")
    #expect(d.several?.pins == [1: 50] && d.several?.typing == 1)
    let typed = d
    d.typeGrams(0, d.grams(0))
    #expect(d == typed)
    #expect(d.thumb == 303) // 115 g and 50 g
}

@Test func typingOverWhatFitsLeavingAndKeep() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    for text in ["5", "50", "500", "5000"] { d.typeGrams(1, text) }
    #expect(grams(d) == ["1", "5000"], "the field being typed in is not left as typed")
    #expect(d.thumb == 989)
    d.leaveGrams()
    #expect(grams(d) == ["1", "92"]) // 500 / 5.4
    d.typeGrams(1, "")
    #expect(d.grams(1) == "")
    // Straight into the other field, before the screen has said the first one was left.
    d.typeGrams(0, "100")
    #expect(d.several?.typing == 0)
    #expect(d.several?.pins == [0: 100])
    #expect(d.grams(1) != "")
    d.keep(1)
    #expect(d.several?.pins.count == 2 && d.several?.typing == nil)
    d.typeCalories("1000")
    #expect(d.several?.pins.count == 2, "a change of the calories let go of a kept weight")
    d.slide(to: 0)
    #expect(d.several?.pins == [:])
    #expect(d.grams(1) == "0")
}

@Test func aCommaIsADecimalPointInCaloriesToUseAndInAWeight() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    d.typeCalories("499,5")
    #expect(d.several?.shown(kcalToUse: d.kcal).noCalories == false)
    d.typeGrams(1, "12,5")
    #expect(d.several?.pins == [1: 12.5])
    #expect(d.grams(1) == "12,5")
    d.leaveGrams()
    #expect(d.grams(1) == "12")
}

@Test func notAFoodChangesNothingAndIsSaid() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    d.typeFood("granite")
    let before = d
    var said = d.show(try lookup(ServerAnswers.lookupNotAFood))
    #expect(said == "Granite is a rock, not a food.")
    #expect(d == before)
    let silent = ServerAnswers.lookupNotAFood.replacingOccurrences(of: "Granite is a rock, not a food.", with: "")
    said = d.show(try lookup(silent), for: SavedLookup(id: 9, text: "x", usedAt: "", logged: false))
    #expect(said == "The AI does not know that as a food.")
    #expect(d == before)
}

@Test func aSavedLookupIsSaidToHaveUsedNoAI() throws {
    var d = try draft(500, ServerAnswers.lookupReused)
    #expect(d.reusedLine == "From your recent lookup “Peanut butter”, so no AI was used.")
    #expect(d.lookupID == 5)
    let entry = try #require(try listed(ServerAnswers.lookupsSix).lookups.first)
    var refused = d.show(try lookup(ServerAnswers.lookupUse), for: entry)
    #expect(refused == nil)
    #expect(d.food == "cherry ice cream with nutella" && d.reused?.id == 6)
    // Asked again, the AI was used.
    refused = d.show(try lookup(ServerAnswers.lookupAsk), for: entry)
    #expect(refused == nil)
    #expect(d.reused == nil && d.lookupID == 6)
    // Removed: the food stays, no longer from a saved lookup.
    _ = d.show(try lookup(ServerAnswers.lookupUse), for: entry)
    d.removed(5)
    #expect(d.lookupID == 6 && d.reused?.id == 6)
    d.removed(6)
    #expect(d.lookupID == nil && d.reused == nil && d.several != nil)
}

// ---- a product, a label

@Test func aProductFillsTheScreenAsThePagesDoes() throws {
    var d = try draft(500, ServerAnswers.lookupReused)
    d.show(jar())
    let one = try #require(d.one)
    #expect(d.food == "Creamy Peanut Butter")
    #expect([one.name, one.kcal, one.grams] == ["Creamy Peanut Butter", "588", "100"])
    #expect([one.unitPlural, one.unitOne] == ["tbsp", "tbsp"] && one.unitG == 16)
    #expect(d.found?.notes == "Numbers per 100 g from Open Food Facts.")
    #expect(d.found?.credit == ProductInfo.credit(jar()) && d.found?.credit != nil)
    #expect(d.lookupID == nil && d.reused == nil, "a barcode is not a saved lookup")

    d.show(jar(name: "Orange juice", kcal: 45, servingG: 240, servingText: "1 cup (240 ml)", unit: "ml", source: "usda"))
    #expect(d.one?.unitPlural == "cups" && d.one?.unitOne == "cup" && d.one?.unitG == 240)
    #expect(d.found?.notes == "Numbers per 100 ml from USDA FoodData Central. It is measured in millilitres, so read grams as millilitres.")

    d.show(jar(name: "", servingG: nil, servingText: "", guess: ServingGuess(servingG: 35, servingText: "3 cookies (35g)")))
    #expect(d.food == "Unnamed product")
    #expect(d.one?.unitPlural == "cookies" && d.one?.unitOne == "cookie")
    #expect(d.found?.notes == "Numbers per 100 g from Open Food Facts. The serving size is the AI's guess, not what is printed.")

    d.show(jar(servingG: nil, servingText: ""))
    #expect(d.one?.unitPlural == "" && d.one?.unitOne == "" && d.one?.unitG == 0)

    d.show(jar(servingG: 55, servingText: "", source: "label", barcode: nil, mine: true))
    #expect(d.one?.unitPlural == "servings" && d.one?.unitOne == "serving" && d.one?.unitG == 55)
    #expect(d.found?.notes == "Numbers per 100 g from a label you photographed.")
    #expect(d.found?.credit == nil)
}

@Test func theLabelsCaloriesTypedInStartEmpty() throws {
    var d = UseUpDraft(calories: 500, slot: nil)
    d.typeFood("  Crunchy granola ")
    #expect(d.lookUpButton == "Look it up with AI")
    d.enterFromLabel()
    #expect(d.lookUpButton == "Look up another food")
    #expect([d.one?.name, d.one?.kcal, d.one?.grams] == ["Crunchy granola", "", ""])
    #expect(d.found?.notes == "" && d.lookupID == nil)
    // Add asks for each number that is missing, then saves.
    #expect(d.add(day: "2026-12-08", slot: "lunch") == .missing(.kcal))
    d.one?.kcal = "190"
    #expect(d.add(day: "2026-12-08", slot: "lunch") == .missing(.grams))
    // A 0 is typed, not missing: what is wrong with it is said.
    d.one?.kcal = "0"
    #expect(d.add(day: "2026-12-08", slot: "lunch") == .refused("This food has no calories to count.", .kcal))
    d.one?.kcal = "190"
    d.one?.grams = "0"
    #expect(d.add(day: "2026-12-08", slot: "lunch") == .refused("The grams must be more than 0.", .grams))
    d.one?.grams = "32"
    guard case .send(let body) = d.add(day: "2026-12-08", slot: "lunch") else {
        Issue.record("Add sends nothing")
        return
    }
    #expect(try sent(body) == #"{"day":"2026-12-08","items":[{"calories":499,"carbs_g":0,"fat_g":0,"grams":84,"name":"Crunchy granola","portion":"84 g","protein_g":0}],"note":"","slot":"lunch","source":"manual","title":"Crunchy granola"}"#)
    d.one?.name = " "
    #expect(d.add(day: "2026-12-08", slot: "lunch") == .missing(.name))
    d.one?.name = String(repeating: "a", count: 130)
    #expect(d.one?.name.count == 120)
}

// ---- the buttons

@Test func addSendsTheMealWithTheLookupItCameFrom() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    d.typeGrams(1, "50")
    guard case .send(let body) = d.add(day: "2026-12-08", slot: "dinner") else {
        Issue.record("Add sends nothing")
        return
    }
    #expect(try sent(body) == #"{"day":"2026-12-08","items":[{"calories":230,"carbs_g":27.6,"fat_g":12.7,"grams":115,"name":"Cherry ice cream","portion":"115 g","protein_g":4},{"calories":270,"carbs_g":29,"fat_g":15.5,"grams":50,"name":"Nutella","portion":"50 g","protein_g":3}],"lookup_id":6,"note":"","slot":"dinner","source":"manual","title":"Cherry ice cream with Nutella"}"#)
    d.typeCalories("1")
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused(UseUpDraft.tooFewCalories, .caloriesToUse))
    #expect(UseUpDraft(calories: 500, slot: nil).add(day: "2026-12-08", slot: "dinner") == .nothing)
}

@Test func severalFoodsAtNothingSayWhy() throws {
    // Every weight typed as 0, with calories to use.
    var d = try draft(500, ServerAnswers.lookupTwo)
    d.typeGrams(0, "0")
    d.typeGrams(1, "0")
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused("The grams must be more than 0.", .grams))
    // With none to use, it is the calories to use.
    d.typeCalories("0")
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused(UseUpDraft.tooFewCalories, .caloriesToUse))
    // Foods with no calories, each kept at the 0 g it shows.
    let none = ServerAnswers.lookupTwo
        .replacingOccurrences(of: #""kcal_per_100g":200"#, with: #""kcal_per_100g":0"#)
        .replacingOccurrences(of: #""kcal_per_100g":540"#, with: #""kcal_per_100g":0"#)
    var water = try draft(500, none)
    #expect(water.add(day: "2026-12-08", slot: "dinner") == .nothing)
    water.keep(0)
    water.keep(1)
    #expect(water.add(day: "2026-12-08", slot: "dinner") == .refused("These foods have no calories to count.", .grams))
}

@Test func aWeightCutAsTheCursorLeavesIsNoEdit() throws {
    var d = try draft(500, ServerAnswers.lookupTwo)
    d.typeCalories("1")
    var edits = d.foodEdits
    d.typeGrams(1, "50")
    #expect(d.foodEdits > edits)
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused(UseUpDraft.tooFewCalories, .caloriesToUse))
    edits = d.foodEdits
    d.leaveGrams()
    #expect(d.several?.pins == [1: 0], "leaving did not cut the weight")
    #expect(d.foodEdits == edits, "the cut counted as an edit")
    d.keep(0)
    #expect(d.foodEdits > edits)
    edits = d.foodEdits
    d.slide(to: 700)
    #expect(d.foodEdits > edits)
    edits = d.foodEdits
    _ = d.show(try lookup(ServerAnswers.lookupTwo))
    #expect(d.foodEdits > edits)
    // Under 1 g typed for the last food, the other at 0: the reason is the same before and after the cut.
    d.typeCalories("500")
    d.typeGrams(0, "0")
    d.typeGrams(1, "0.5")
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused(UseUpDraft.noGrams, .grams))
    d.leaveGrams()
    #expect(d.add(day: "2026-12-08", slot: "dinner") == .refused(UseUpDraft.noGrams, .grams))
}

@Test func theLookupNeedsItsTwoFields() {
    var d = UseUpDraft(calories: 1196, slot: nil)
    #expect(d.kcal == "1196")
    #expect(d.lookUp() == .missing(.food))
    d.typeFood("cheddar ")
    #expect(d.lookUp() == .send("cheddar "))
    d.typeCalories("")
    #expect(d.lookUp() == .missing(.caloriesToUse))
    d.typeCalories("-5")
    #expect(d.lookUp() == .refused("Value must be greater than or equal to 0", .caloriesToUse))
    d.typeFood(String(repeating: "é", count: 201))
    #expect(d.food.utf16.count == 200)
}

@Test func theRequests() throws {
    let ask = try FoodLookup.lookUp("cheddar ")
    #expect(ask.method == "POST" && ask.path == "/api/foods/lookup")
    #expect(ask.body.map { String(decoding: $0, as: UTF8.self) } == #"{"food":"cheddar "}"#)
    #expect(FoodLookup.use(6) == APIRequest(method: "POST", path: "/api/foods/lookups/6/use"))
    #expect(FoodLookup.ask(6) == APIRequest(method: "POST", path: "/api/foods/lookups/6/ask"))
    #expect(FoodLookup.remove(6) == APIRequest(method: "DELETE", path: "/api/foods/lookups/6"))
}

// ---- the recent lookups

@Test func theListFollowsEachLookup() throws {
    var d = UseUpDraft(calories: 500, slot: nil)
    #expect(d.lookups.isLoading && d.lookups.note == "Loading…")
    // A lookup answered while the list was being asked for: the answer is out of date, and is asked for again.
    let asked = d.lookups.changes
    _ = d.show(try lookup(ServerAnswers.lookupTwo))
    var taken = d.lookups.loaded(try listed(ServerAnswers.lookupsFive), asked: asked)
    #expect(!taken && d.lookups.isLoading)
    taken = d.lookups.loaded(try listed(ServerAnswers.lookupsFive), asked: d.lookups.changes)
    #expect(taken && d.lookups.shown.map(\.id) == [5, 4, 3, 2, 1])
    #expect(!d.lookups.offersSearch, "five lookups were given a search")
    _ = d.show(try lookup(ServerAnswers.lookupTwo))
    #expect(d.lookups.shown.map(\.id) == [6, 5, 4, 3, 2, 1] && d.lookups.offersSearch)
    _ = d.show(try lookup(ServerAnswers.lookupReused))
    #expect(d.lookups.shown.map(\.id) == [5, 6, 4, 3, 2, 1], "a lookup used again did not move to the top")
    d.gone(4)
    #expect(d.lookups.shown.map(\.id) == [5, 6, 3, 2, 1])
    // One in, the oldest out, at the most the server keeps.
    let five = try listed(ServerAnswers.lookupsFive.replacingOccurrences(of: #""max":30"#, with: #""max":5"#))
    _ = d.lookups.loaded(five, asked: d.lookups.changes)
    _ = d.show(try lookup(ServerAnswers.lookupThree))
    #expect(d.lookups.shown.map(\.id) == [7, 5, 4, 3, 2])
}

@Test func theListsNotes() throws {
    var l = RecentLookups()
    l.loadFailed()
    #expect(l.note == "Could not load your recent lookups." && !l.isLoading)
    _ = l.loaded(try listed(ServerAnswers.lookupsNone), asked: 0)
    #expect(l.note == "Foods you look up with the AI are kept here, so the same food again uses no AI.")
    _ = l.loaded(try listed(ServerAnswers.lookupsSix), asked: 0)
    #expect(l.note == nil)
    l.loadFailed()
    #expect(l.note == nil, "a list that is there was called missing")
    l.filter = " NUTELLA  ice "
    #expect(l.shown.map(\.id) == [6])
    l.filter = "nutella rice"
    #expect(l.shown.isEmpty && l.note == "No recent lookup matches that.")
}

@Test func whenALookupWasUsed() throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    let entry = try #require(try listed(ServerAnswers.lookupsLogged).lookups.first { $0.id == 5 })
    #expect(entry.logged)
    #expect(entry.usedLine(in: utc) { $0 == "2026-12-08" ? "Today" : "?" } == "Used today")
    #expect(entry.usedLine(in: utc) { _ in "Yesterday" } == "Used yesterday")
    #expect(entry.usedLine(in: utc) { _ in "Mon, Dec 7" } == "Used on Mon, Dec 7")
    #expect(SavedLookup(id: 1, text: "x", usedAt: "soon", logged: false).usedLine { _ in "Today" } == "Used before")
    #expect(entry.askLabel == "Ask the AI again about Peanut butter")
}

@Test func theLineOnAIUses() throws {
    func line(left: Int) throws -> String {
        let json = #"{"per":"month","allowed":3,"used":\#(3 - left),"left":\#(left),"renews_at":"2027-01-01T00:00:00.000Z","shared_out":false,"paused":false,"heading":"","left_text":"\#(left) of 3 left.","out_text":"None left. Back on {date}.","note":null,"notice":null}"#
        return UseUpDraft.aiLine(try JSONDecoder().decode(AIAllowance.self, from: Data(json.utf8))) { _ in "January 1" }
    }
    let some = try line(left: 2)
    let none = try line(left: 0)
    #expect(some == "2 of 3 left.")
    #expect(none == "None left. Back on January 1. A food you looked up before still needs no AI.")
}
