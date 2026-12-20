import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// Logging a past meal again (#31, C1): `itemGrams` on test/log-again.test.js's own rows, `pickAgain`,
// `scaledItems` and the bodies the page sends, the amount screen's words, and the list and its search,
// on the server's answers (AgainAnswers.swift). AgainDigestTests.swift sets the port against the page's
// code on generated inputs.

private func grams(_ portion: String, _ saved: Double? = nil) -> Double? {
    Again.itemGrams(AgainFood(name: "Food", portion: portion, grams: saved, calories: 0, proteinG: 0, carbsG: 0, fatG: 0))
}

private func recent(_ text: String) throws -> RecentMeals {
    try JSONDecoder().decode(RecentMeals.self, from: Data(text.utf8))
}

private func meal(_ title: String, in text: String = ServerAnswers.recentFew) throws -> Meal {
    try #require(try recent(text).meals.first { $0.title == title })
}

/// JSON text with its keys sorted, so a body the app sends and the page's can be compared whatever order
/// each writes its keys in.
private func sorted(_ data: Data) throws -> String {
    let object = try JSONSerialization.jsonObject(with: data)
    return String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
}

private func sent(_ body: MealBody) throws -> String {
    try sorted(try #require(try APIRequest.post("/api/meals", json: body).body))
}

/// A number written as the page's `toLocaleString` writes it in the US, for the lines that use it.
private func whole(_ x: Double) -> String { JS.string(Numbers.round(x)) }

// MARK: itemGrams

@Test func itemGramsReadsTheRowsOfTheWebsitesTest() {
    // test/log-again.test.js, "itemGrams reads a weight from the old portions that have one inside them",
    // every row in its order.
    let rows: [(portion: String, saved: Double?, want: Double?)] = [
        ("130 g (about 4.5 oz)", nil, 130),
        ("about 90 grams", nil, 90),
        ("2 cookies (about 45 g each)", nil, 90),
        ("1.5 slices (30 g each)", nil, 45),
        ("1/2 cup (120 g)", nil, 120),
        ("1 cup (240 g)", nil, 240),
        ("1 slice (~30 g)", nil, 30),
        ("2 cans (355 g each)", nil, 710),
        ("100g (2 servings)", nil, 100),
        ("1 1/2 cookies (45 g each)", nil, nil),
        ("2 1/2 cookies (45 g each)", nil, nil),
        ("1/2 cookie (45 g each)", nil, nil),
        ("8 oz steak (113 g each)", nil, nil),
        ("2 cups (240 g each)", nil, nil),
        ("2 cookies (45 g each) and 1 apple (100 g)", nil, nil),
        ("2 cookies (45 g each), 1 apple (100 g)", nil, nil),
        ("1 cup (240 g) (about 8 oz) (200 g)", nil, nil),
        ("2 x 100 g", nil, nil),
        ("1.5 kg", nil, nil),
        ("3 oz (85 g)", nil, nil),
        ("2 cookies (45 g ea.)", nil, nil),
        ("100 cookies (60 g each)", nil, nil),
        ("1 whole (5001 g)", nil, nil),
        ("1 whole (5000 g)", nil, 5000),
        ("2 cookies (90 g)", nil, nil),
        ("some (45 g each)", nil, nil),
        ("1 cup", nil, nil),
        ("1 cup (240 ml)", nil, nil),
        ("1 cup (5 kg)", nil, nil),
        ("1 cup (0 g)", nil, nil),
        ("1 cup (240 g)", 200, 200),
        ("3 inch cookie (30 g each)", nil, nil),
        ("12 inch pizza (100 g each)", nil, nil),
        ("6 cm roll (40 g each)", nil, nil),
        ("0 cup (240 g)", nil, nil),
        ("-1 cup (240 g)", nil, nil),
        ("0 cookies (45 g each)", nil, nil),
        ("2 g cookies (45 g each)", nil, nil),
        ("2 x 3 inch brownies (40 g each)", nil, nil),
        ("2 yd rolls (50 g each)", nil, nil),
        ("2 metre subs (300 g each)", nil, nil),
        ("2 meters (5 g each)", nil, nil),
        ("2 medium eggs (50 g each)", nil, 100),
        ("2 mini muffins (30 g each)", nil, 60),
        ("2 minis (20 g each)", nil, 40),
        ("2 x 100 g", nil, nil),
        ("130 g of chicken", nil, 130),
    ]
    #expect(rows.count == 47)
    for row in rows {
        #expect(grams(row.portion, row.saved) == row.want, "\(row.portion)")
    }
}

@Test func itemGramsMatchesAsJavaScriptsPatternsDo() {
    // Each answer read from the page's itemGrams in Node 22: the `i` flag without `u` folds ASCII letters
    // only, `\d` is ASCII, `\s` is JavaScript's white space, and `\b` knows ASCII words only.
    let rows: [(portion: String, want: Double?)] = [
        ("130 GRAMS", 130),
        ("130 Grams of rice", 130),
        ("130 gram\u{017F}", 130), // the long s is no "s", and no word character either: "130 gram" then a boundary
        ("130 gramsy", nil),
        ("130 g_", nil),
        ("130\u{00A0}g", 130),
        ("130\u{180E}g", nil),
        ("\u{0661}30 g", nil),
        ("about\u{FEFF}90 grams", 90),
        ("about\u{200B}90 grams", nil),
        ("ABOUT 90 G", 90),
        ("  130 g  ", 130),
        ("2 COOKIES (45 G EACH)", 90),
        ("2 cookies (45 g\u{00A0}each)", 90),
        ("2 cookies (45 g\u{180E}each)", nil),
        ("2 \u{017F}lices (30 g each)", nil),
        ("2 cookies (45 g each) band", 90),
        ("2 cookies (45 g each) ANDy", 90),
        ("2 cookies (45 g each)_and", 90),
        ("1 cup (240\u{00A0}g)", 240),
        ("2 KG (100 g each)", nil),
        ("2 X (100 g each)", nil),
        ("1 cup (~ 30 g)", nil),
        ("1 cup (about30 g)", nil),
    ]
    for row in rows {
        #expect(grams(row.portion) == row.want, "\(row.portion.unicodeScalars.map { String($0.value, radix: 16) })")
    }
    // A weight saved wins; none, 0 or one below 0 leaves the portion to say.
    #expect(grams("1 cup", 130) == 130)
    #expect(grams("130 g", -5) == 130)
    #expect(grams("1 cup", 0) == nil)
}

@Test func aFoodTypedInTheEditorIsReadAsTheEditorReadsIt() {
    let typed = MealDraft.Item(name: "Rice", portion: "1 cup", grams: "1,5", calories: "205", protein: "4.3", carbs: "", fat: "abc")
    let food = AgainFood(typed: typed)
    #expect(food.grams == 1.5, "a lone comma is the decimal point")
    #expect(food.calories == 205)
    #expect(food.carbsG == 0)
    #expect(food.fatG == 0)
    #expect(Again.itemGrams(food) == 1.5)
    #expect(Again.itemGrams(AgainFood(typed: MealDraft.Item(name: "Rice", portion: "158 g", grams: "", calories: "", protein: "", carbs: "", fat: ""))) == 158)
}

// MARK: pickAgain

@Test func pickAgainWeighsAMealWhenEveryFoodHasAWeight() throws {
    let stirFry = AgainPick(try meal("Chicken stir fry"))
    #expect(stirFry.total == 399)
    #expect(stirFry.startAmount == "399")
    #expect(stirFry.thumbFrom == 2)
    #expect(stirFry.amountLabel == "What it weighs this time, in grams")
    #expect(stirFry.enterAmount == "Enter the weight in grams.")
    #expect(stirFry.lastTime(whole) == "Last time it weighed 399 g and came to 484 kcal.")

    // No weight saved, but one in the portion.
    let cookies = AgainPick(try meal("Chocolate chip cookies"))
    #expect(cookies.total == 90)
    #expect(cookies.thumbFrom == nil)

    let oatmeal = AgainPick(try meal("Oatmeal with honey"))
    #expect(oatmeal.total == nil)
    #expect(oatmeal.startAmount == "1")
    #expect(oatmeal.thumbFrom == nil)
    #expect(oatmeal.amountLabel == "How much this time (1 is the same amount, 0.5 is half, 2 is double)")
    #expect(oatmeal.enterAmount == "Enter how much you had.")
    #expect(oatmeal.lastTime(whole) == "Last time it came to 230 kcal. Not every food in it has a weight saved, so say how much you had compared with then.")
}

@Test func aPhotosTagThatIsEmptyIsNoPhoto() {
    let food = AgainFood(name: "Toast", portion: "", grams: nil, calories: 80, proteinG: 3, carbsG: 15, fatG: 1)
    #expect(AgainPick(id: 7, title: "Toast", foods: [food], thumbV: "").thumbFrom == nil)
    #expect(AgainPick(id: 7, title: "Toast", foods: [food], thumbV: nil).thumbFrom == nil)
    #expect(AgainPick(id: 7, title: "Toast", foods: [food], thumbV: "abc").thumbFrom == 7)
}

@Test func weightsThatRoundToNothingGiveNoTotal() {
    // `round(sum) || null`: 0.4 g in all rounds to 0, which is no weight.
    let crumb = AgainFood(name: "Crumb", portion: "", grams: 0.4, calories: 1, proteinG: 0, carbsG: 0, fatG: 0)
    let pick = AgainPick(id: 1, title: "Crumb", foods: [crumb], thumbV: nil)
    #expect(pick.total == nil)
    #expect(pick.startAmount == "1")
}

// MARK: scaledItems and the bodies

@Test func addSendsWhatThePageSendsForAWeighedMeal() throws {
    let pick = AgainPick(try meal("Chicken stir fry"))
    let foods = try #require(pick.scaled("300"))
    #expect(try sent(pick.body(foods, day: "2026-12-08", slot: "dinner")) == sorted(Data(ServerAnswers.pageStirFryAt300.utf8)))
    #expect(foods.map(\.portion) == ["113 g", "68 g", "119 g"])
    #expect(AgainPick.detail(foods) == "Protein 40.1 g, carbs 38 g, fat 4.6 g.")
    // No `thumb` key: the server copies the photo only when none is sent.
    let text = String(decoding: try #require(try APIRequest.post("/api/meals", json: pick.body(foods, day: "2026-12-08", slot: "dinner")).body), as: UTF8.self)
    #expect(!text.contains("\"thumb\""))
    #expect(text.contains("\"thumb_from\":2"))
}

@Test func addSendsWhatThePageSendsForAShareOfLastTime() throws {
    let pick = AgainPick(try meal("Oatmeal with honey"))
    let foods = try #require(pick.scaled("0.5"))
    #expect(try sent(pick.body(foods, day: "2026-12-08", slot: "breakfast")) == sorted(Data(ServerAnswers.pageOatmealAtHalf.utf8)))
    // A lone comma is the decimal point, as in every number the app reads.
    #expect(pick.scaled("0,5") == foods)
}

@Test func theSameAmountKeepsEachPortionAsItWas() throws {
    let pick = AgainPick(try meal("Chicken stir fry"))
    let foods = try #require(pick.scaled("399"))
    #expect(foods.map(\.portion) == ["150 g", "1 cup (91 g)", "1 cup"])
    #expect(foods.map(\.grams) == [150, 91, 158])
    #expect(foods.map(\.calories) == [248, 31, 205])
    let oatmeal = try #require(AgainPick(try meal("Oatmeal with honey")).scaled("1"))
    #expect(oatmeal.map(\.portion) == ["1 cup", "1 tbsp"])
}

@Test func noAmountGivesNoFoods() throws {
    let pick = AgainPick(try meal("Chicken stir fry"))
    for amount in ["", "0", "-3", "abc", "0,0", " "] {
        #expect(pick.scaled(amount) == nil, "\(amount)")
    }
}

@Test func aShareOfAFoodWithNoPortionSaysTheAmountLastTime() throws {
    let food = AgainFood(name: "Soup", portion: "", grams: nil, calories: 100, proteinG: 1, carbsG: 2, fatG: 3)
    let pick = AgainPick(id: 1, title: "Soup", foods: [food], thumbV: nil)
    let foods = try #require(pick.scaled("2"))
    #expect(foods[0].portion == "2 × the amount last time")
    #expect(foods[0].grams == nil)
    #expect(foods[0].calories == 200)
    #expect(try #require(pick.scaled("0.333")).first?.portion == "0.33 × the amount last time")
}

@Test func aWeightUnderHalfAGramIsWrittenInTenths() throws {
    // `${round(grams) || grams} g`, and never below 0.1 g.
    let pinch = AgainFood(name: "Salt", portion: "1 g", grams: 1, calories: 0, proteinG: 0, carbsG: 0, fatG: 0)
    let pick = AgainPick(id: 1, title: "Salt", foods: [pinch], thumbV: nil)
    #expect(pick.scaled("0.2")?.first?.portion == "0.2 g")
    #expect(pick.scaled("0.01")?.first?.grams == 0.1)
    #expect(pick.scaled("0.01")?.first?.portion == "0.1 g")
}

@Test func aPortionIsCutAt120Units() throws {
    // 70 emoji are 140 UTF-16 units, two each.
    let long = String(repeating: "\u{1F36A}", count: 70)
    let food = AgainFood(name: "Cookies", portion: long, grams: nil, calories: 100, proteinG: 0, carbsG: 0, fatG: 0)
    let pick = AgainPick(id: 1, title: "Cookies", foods: [food], thumbV: nil)
    #expect(pick.scaled("2")?.first?.portion == "2 × " + String(repeating: "\u{1F36A}", count: 58), "4 units and 58 emoji")
    // "2.25 × " is 7 units, so the cut falls in the middle of the 57th emoji: JavaScript keeps half of it,
    // which a Swift string cannot hold, so it is U+FFFD, as `toWellFormed()` writes it.
    let cut = try #require(pick.scaled("2.25")?.first?.portion)
    #expect(cut.utf16.count == 120)
    #expect(cut == "2.25 × " + String(repeating: "\u{1F36A}", count: 56) + "\u{FFFD}")
}

@Test func changeTheFoodsFirstOpensTheEditorOnWhatAddWouldSend() throws {
    let pick = AgainPick(try meal("Chicken stir fry"))
    let foods = try #require(pick.scaled("300"))
    let draft = pick.draft(foods, day: "2026-12-08", slot: "dinner")
    #expect(draft.id == nil)
    #expect(draft.heading == "New meal")
    #expect(draft.title == "Chicken stir fry")
    #expect(draft.note == "")
    #expect(draft.photo == .keep)
    #expect(draft.thumbV == "0Yv7Ab6ohFYKd4A-")
    #expect(draft.thumbFrom == 2)
    #expect(draft.items.map(\.grams) == ["112.8", "68.4", "118.8"])
    #expect(draft.items.map(\.calories) == ["186", "23", "154"])
    // Saved untouched, it sends what Add would have.
    #expect(try sent(try #require(draft.body())) == sorted(Data(ServerAnswers.pageStirFryAt300.utf8)))
    // A food with no weight has an empty Grams field, as the page's `value: it.grams ?? ""`.
    let oatmeal = AgainPick(try meal("Oatmeal with honey"))
    let half = oatmeal.draft(try #require(oatmeal.scaled("0.5")), day: "2026-12-08", slot: nil)
    #expect(half.items.map(\.grams) == ["", ""])
    #expect(half.thumbFrom == nil)
    #expect(half.slot == nil)
}

// MARK: From the editor

@Test func theEditorsLogThisAgainStartsFromWhatTheEditorHolds() throws {
    var draft = MealDraft(editing: try meal("Chicken stir fry"))
    var pick = try #require(AgainPick(editing: draft))
    #expect(pick.id == 2)
    #expect(pick.title == "Chicken stir fry")
    #expect(pick.total == 399)
    #expect(pick.thumbFrom == 2)

    // An edit not saved is what is logged again; a food with no name is left out.
    draft.items[0].grams = "200"
    draft.items[1].name = "  "
    draft.title = "   "
    pick = try #require(AgainPick(editing: draft))
    #expect(pick.foods.map(\.name) == ["Chicken breast", "White rice, cooked"])
    #expect(pick.total == 358)
    #expect(pick.title == "Chicken breast", "the first named food's name, for a title left blank")

    // No food named: the button does nothing. A meal not saved has no such button.
    for i in draft.items.indices { draft.items[i].name = "" }
    #expect(AgainPick(editing: draft) == nil)
    #expect(AgainPick(editing: MealDraft.numbers(day: "2026-12-08", slot: nil, note: "")) == nil)
}

// MARK: The list

@Test func theListAndItsSearchOnTheServersAnswer() throws {
    var list = AgainList(try recent(ServerAnswers.recentFew))
    #expect(list.more == false)
    #expect(!list.offersSearch, "three meals, and no more")
    #expect(list.shown.map(\.title) == ["Oatmeal with honey", "Chicken stir fry", "Chocolate chip cookies"])
    #expect(list.partialLine == nil)

    // With every meal loaded, nothing is asked of the server.
    #expect(list.type("STIR") == nil)
    #expect(list.shown.map(\.id) == [2])
    #expect(list.type("fry  chicken") == nil)
    #expect(list.shown.map(\.id) == [2], "every word, in any order")
    #expect(list.type("honey") == nil)
    #expect(list.shown.map(\.id) == [3], "a food's name counts")
    #expect(list.type("beef") == nil)
    #expect(list.shown.isEmpty)
    #expect(list.emptyLine == "No saved meal matches that.")
    #expect(list.type("   ") == nil)
    #expect(list.shown.count == 3)

    #expect(AgainList(RecentMeals(meals: [], more: false)).emptyLine == "You have not saved a meal yet.")
}

@Test func withMoreMealsThanTheListASearchAsksTheServer() throws {
    let loaded = try recent(ServerAnswers.recentFew).meals
    var list = AgainList(meals: loaded, more: true)
    #expect(list.offersSearch)
    #expect(list.type("stir") == "/api/meals/recent?q=stir")
    // Until the server answers, the loaded meals that match.
    #expect(list.shown.map(\.id) == [2])
    #expect(list.type("stew") == "/api/meals/recent?q=stew")
    #expect(list.shown.isEmpty)
    #expect(list.emptyLine == "Looking…")
    // An answer for what the field no longer holds is not used.
    list.answered("stir", try recent(ServerAnswers.recentStir))
    #expect(list.found == nil)
    #expect(list.emptyLine == "Looking…")
    list.answered("stew", RecentMeals(meals: [], more: false))
    #expect(list.emptyLine == "No saved meal matches that.")

    #expect(list.type("stir") == "/api/meals/recent?q=stir")
    list.answered("stir", try recent(ServerAnswers.recentStir))
    #expect(list.shown.map(\.title) == ["Chicken stir fry"])

    // A failed search: the loaded meals that match, said to be perhaps only some; with none, that it failed.
    #expect(list.type("chicken") != nil)
    list.searchFailed("chicken")
    #expect(list.shown.map(\.id) == [2])
    #expect(list.partialLine == "Could not search all your meals. Try again.")
    #expect(list.type("beef") != nil)
    list.searchFailed("beef")
    #expect(list.shown.isEmpty)
    #expect(list.emptyLine == "Could not search. Try again.")
    // A keystroke forgets it, and a failure for what the field no longer holds is not said.
    _ = list.type("beef ")
    #expect(list.failed == nil)
    list.searchFailed("beef")
    #expect(list.failed == nil)
}

@Test func aSearchsAddressHasNoControlCharacterAndNoWhiteSpaceAtItsEnds() {
    #expect(AgainList.searchPath(" beef stew ") == "/api/meals/recent?q=beef%20stew")
    #expect(AgainList.searchPath("a\u{0000}b") == "/api/meals/recent?q=a%20b")
    #expect(AgainList.searchPath("x\u{0085}y\u{009F}") == "/api/meals/recent?q=x%20y")
    #expect(AgainList.searchPath("\u{0085}") == "/api/meals/recent?q=")
    #expect(AgainList.searchPath("100% & caf\u{00E9}") == "/api/meals/recent?q=100%25%20%26%20caf%C3%A9")
    // U+0085 is no white space to JavaScript's trim, so the text is searched for; made a space, it is nothing.
    var list = AgainList(meals: [], more: true)
    #expect(list.type("\u{0085}") == "/api/meals/recent?q=")
}

@Test func theSearchFieldKeeps100Units() {
    #expect(AgainList.limited(String(repeating: "a", count: 101)) == String(repeating: "a", count: 100))
    let emoji = String(repeating: "a", count: 99) + "\u{1F355}"
    #expect(AgainList.limited(emoji) == String(repeating: "a", count: 99), "a character is kept whole or not at all")
}

@Test func aSearchAnsweredForOneSpellingIsNotUsedForAnother() {
    // "café" with one character and with "e" and an accent are different texts to the page.
    let cafe = Meal(id: 9, day: "2026-12-08", title: "Caf\u{00E9} latte", note: "", source: .manual, slot: nil, thumbV: nil, hasThumb: false, items: [])
    let toast = Meal(id: 1, day: "2026-12-08", title: "Toast", note: "", source: .manual, slot: nil, thumbV: nil, hasThumb: false, items: [])
    var list = AgainList(meals: [toast], more: true)
    _ = list.type("caf\u{00E9}")
    list.answered("caf\u{00E9}", RecentMeals(meals: [cafe], more: false))
    #expect(list.shown.map(\.id) == [9])
    _ = list.type("cafe\u{0301}")
    list.answered("caf\u{00E9}", RecentMeals(meals: [cafe], more: false))
    #expect(list.shown.isEmpty)
    #expect(list.emptyLine == "Looking…")
}

@Test func recentMealsReadsTheServersAnswer() throws {
    let answer = try recent(ServerAnswers.recentFew)
    #expect(answer.meals.count == 3)
    #expect(answer.meals[1].thumbV == "0Yv7Ab6ohFYKd4A-")
    #expect(try recent(#"{"meals":[]}"#).more == false, "the page reads `!!more`")
    let saved = try JSONDecoder().decode(MealSaved.self, from: Data(ServerAnswers.savedAgain.utf8))
    #expect(saved == MealSaved(id: 4, photosRemoved: 0))
    #expect(saved.notice == nil)
    let day = try JSONDecoder().decode(DayAnswer.self, from: Data(ServerAnswers.dayAfterAgain.utf8))
    #expect(day.meals.first?.thumbV == "0Yv7Ab6ohFYKd4A-", "the copy has the photo")
}

@Test func aRefusedLogAgainIsSaidInTheServersWords() throws {
    let cases: [(status: Int, body: String, message: String)] = [
        (404, ServerAnswers.thumbFromNotTheirs, "Meal not found."),
        (400, ServerAnswers.recentControlCharacter, "q has a control character."),
        (400, ServerAnswers.recentTooLong, "Too big: expected string to have <=100 characters"),
    ]
    for c in cases {
        let error = try #require(APIError.from(status: c.status, body: Data(c.body.utf8), retryAfter: nil))
        #expect(error.kind == .refused)
        #expect(error.message == c.message)
    }
}

// MARK: JavaScript's strings

@Test func toLowerCaseIsJavaScripts() {
    #expect(JS.toLowerCase("\u{039F}\u{0394}\u{039F}\u{03A3}") == "\u{03BF}\u{03B4}\u{03BF}\u{03C2}", "a final sigma")
    #expect(JS.toLowerCase("\u{039F}\u{0394}\u{039F}\u{03A3} 2") == "\u{03BF}\u{03B4}\u{03BF}\u{03C2} 2")
    #expect(JS.toLowerCase("\u{03A3}") == "\u{03C3}", "alone, no word ends with it")
    #expect(JS.toLowerCase("\u{0391}\u{03A3}\u{0391}") == "\u{03B1}\u{03C3}\u{03B1}", "inside a word")
    #expect(JS.toLowerCase("\u{0391}\u{03A3}'") == "\u{03B1}\u{03C2}'", "an apostrophe is passed over")
    #expect(JS.toLowerCase("\u{0130}") == "i\u{0307}", "the full mapping: two characters")
    #expect(JS.toLowerCase("STRA\u{00DF}E") == "stra\u{00DF}e")
    #expect(JS.toLowerCase("\u{212A}") == "k")
}

@Test func wordsAndIncludesAreJavaScripts() {
    #expect(JS.words("  beef \u{00A0}stew\u{2028}") == ["beef", "stew"])
    #expect(JS.words("a\u{180E}b") == ["a\u{180E}b"], "U+180E is no white space")
    #expect(JS.words("   ").isEmpty)
    #expect(JS.includes("cafe\u{0301} latte", "cafe"))
    #expect(!JS.includes("caf\u{00E9} latte", "cafe\u{0301}"))
    #expect(JS.includes("anything", ""))
    #expect(JS.identical("caf\u{00E9}", "caf\u{00E9}"))
    #expect(!JS.identical("caf\u{00E9}", "cafe\u{0301}"))
    #expect(!JS.identical(nil, ""))
}

// MARK: The words

@Test func theScreensWordsAreThePages() {
    #expect(Again.listTitle == "Log a meal again")
    #expect(Again.listIntro == "Pick a meal you saved before. You can change how much of it you had.")
    #expect(Again.findLabel == "Find a meal")
    #expect(Again.findPrompt == "e.g. chicken")
    #expect(Again.amountTitle == "Log it again")
    #expect(Again.changeFirst == "Change the foods first")
    #expect(Again.logThisAgain == "Log this again in a different amount")
    #expect(Again.againButton == "Again")
    #expect(Again.againLabel == "Again: log a past meal again")
}
