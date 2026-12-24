import SnapLogCore
import Testing

// "Use up the N left" (#31, C2a): the split and its pins (UseUp.swift) and the screen's state and words
// around them (UseUpScreen.swift). The cases come first from test/analyze.test.js ("the arithmetic behind
// the screen" and the pins blocks after it), in its order; its seeded tests are in UseUpDigestTests.swift,
// which also pins every answer against the page's own. Then the walks of test/use-up-page.test.js, which
// drive the page's own handlers. The rows after "not in the JavaScript tests" were read from Node 22
// running viewFinish, cut out of public/app.js over the stand-in DOM of test/use-up-page.test.js.
//
// Left out, as they cannot be written in Swift: a pin given as one object rather than a list (the Swift
// split takes a list), and a slider value that is text ("abc" is the middle; here a value that is not
// finite is).

private func food(_ perGram: Double, _ protein: Double = 0, _ carbs: Double = 0, _ fat: Double = 0) -> UseUp.SplitFood {
    UseUp.SplitFood(perGram: perGram, protein: protein, carbs: carbs, fat: fat)
}

private func pin(_ index: Int, _ grams: Double, typing: Bool = false) -> UseUp.Pin {
    UseUp.Pin(index: index, grams: grams, typing: typing)
}

private func gramsOf(_ a: UseUp.Answer?) -> [Double] { a?.rows.map(\.grams) ?? [] }

private func split(_ foods: [UseUp.SplitFood], _ weights: [Double], _ kcal: String, _ pins: [UseUp.Pin] = []) throws -> UseUp.Answer {
    try #require(UseUp.split(foods, weights: weights, kcalToUse: kcal, pins: pins))
}

/// What POST /api/meals needs of each saved item, and what the day's total must obey (`checkAnswer`).
private func checkAnswer(_ a: UseUp.Answer, _ kcalToUse: Double) {
    let budget = Swift.min(kcalToUse, 20000)
    #expect(a.calories <= budget)
    #expect(a.rows.reduce(0) { $0 + $1.calories } == a.calories)
    for r in a.rows {
        #expect(r.grams == r.grams.rounded(.down) && r.grams >= 0 && r.grams <= 20000)
        #expect(r.calories == r.calories.rounded(.down) && r.calories >= 0 && r.calories <= 20000)
        for m in [r.proteinG, r.carbsG, r.fatG] { #expect(m.isFinite && m >= 0 && m <= 2000) }
    }
}

/// 1, 2 and 4 kcal a gram (`PIN_FOODS`).
private let pinFoods = [food(1), food(2), food(4)]

// MARK: - test/analyze.test.js: the split

@Test func roundingEachFoodsCaloriesCannotPushTheTotalOverWhatIsLeft() throws {
    // Two foods at 100.5 kcal each round to 101 and 101: 202 of 201.
    let a = try split([food(1.005), food(1.005)], [1, 1], "201")
    #expect(gramsOf(a) == [100, 100])
    #expect(a.calories <= 201 && a.calories >= 200)
    // Three at x.5 each, and a limit that is not a whole number.
    let b = try split(Array(repeating: food(0.505), count: 3), [1, 1, 1], "150.5")
    #expect(b.calories <= 150)
}

@Test func oneFoodWithNoCaloriesToCountHasNoAnswer() {
    for perGram in [0, Double.nan, .infinity] {
        #expect(UseUp.split([food(perGram)], weights: [1], kcalToUse: "500") == nil)
    }
}

@Test func twoFoodsAtTheSlidersEndsTinyCaloriesLeftAndFoodsThatWeighNothing() throws {
    let ice = food(2, 3, 25, 10)
    let spread = food(5.4, 6, 58, 31)
    // All the way to one food: the other is 0 g, and the whole day's calories are the one's.
    #expect(gramsOf(try split([ice, spread], [1000, 0], "500")) == [250, 0])
    let right = try split([ice, spread], [0, 1000], "500")
    #expect(gramsOf(right) == [0, 92])
    #expect(right.calories <= 500)
    // The middle: the same grams of each.
    let mid = try split([ice, spread], [500, 500], "740")
    #expect(gramsOf(mid) == [100, 100])
    #expect(mid.grams == 200)
    // Less than one gram of anything fits: every row is 0 g and the add button stays off.
    for kcal in ["0", "0.4", "1", "1.9"] {
        let tiny = try split([ice, spread], [800, 200], kcal)
        #expect(tiny.grams == 0, "\(kcal)")
        #expect(tiny.calories <= JS.number(kcal))
    }
    // A food with no calories (water) still gets its share of the weight; all no calories gives no answer.
    let water = food(0)
    #expect(gramsOf(try split([ice, water], [500, 500], "200")) == [100, 100])
    #expect(UseUp.split([water, water], weights: [1, 1], kcalToUse: "200") == nil)
    // Weights that are all 0 are shared equally.
    #expect(gramsOf(try split([ice, ice], [0, 0], "400")) == [100, 100])
    // More calories than a meal holds, and 20,000 g of a food that has almost none.
    let cola = food(0.004, 0, 0.1, 0)
    let big = try split([cola, cola], [1, 1], "30000")
    checkAnswer(big, 30000)
    #expect(gramsOf(big) == [20000, 20000])
}

@Test func threeFoodsTypingOneFoodsGramsHoldsItAndRefillsTheOthersInTheirProportions() throws {
    let weights: [Double] = [60, 30, 10]
    #expect(gramsOf(try split(pinFoods, weights, "1000")) == [375, 187, 62])
    // 100 g of the first (100 kcal): 900 kcal remain for the other two, 3 : 1 by weight.
    let pinned = try split(pinFoods, weights, "1000", [pin(0, 100)])
    #expect(pinned.rows[0].grams == 100)
    let byWeight: Double = 30 * 2 + 10 * 4
    let second = (900 * 30 / byWeight).rounded(.down)
    let third = (900 * 10 / byWeight).rounded(.down)
    #expect(Array(gramsOf(pinned)[1...]) == [second, third])
    // The others are refilled in the proportions they had.
    #expect(abs(pinned.exact[1] / pinned.exact[2] - 3) < 1e-9)
    // More than fits is cut to what fits, and the others are left with nothing.
    #expect(gramsOf(try split(pinFoods, weights, "1000", [pin(0, 5000)])) == [1000, 0, 0])
    #expect(gramsOf(try split(pinFoods, weights, "1000", [pin(2, 5000)])) == [0, 0, 250])
    // A typed 0 leaves the others to use the whole day.
    #expect(try split(pinFoods, weights, "1000", [pin(0, 0)]).calories == 1000)
}

// MARK: - test/analyze.test.js: several foods held at once

@Test func severalPinsEachFoodHeldHoldsExactlyAndTheRestShareWhatIsLeft() throws {
    let two = try split(pinFoods, [60, 30, 10], "1000", [pin(0, 100), pin(1, 150)])
    // 100 + 300 kcal held, 600 left for the 4 kcal food.
    #expect(gramsOf(two) == [100, 150, 150])
    #expect(two.calories == 1000)
    // Four foods, two held, the other two share in their proportions (weights 30 : 10).
    let a = try split(pinFoods + [food(8)], [60, 30, 10, 20], "1000", [pin(0, 100), pin(3, 25)])
    #expect(a.rows[0].grams == 100)
    #expect(a.rows[3].grams == 25)
    #expect(a.exact[1] > 0 && a.exact[2] > 0)
    #expect(abs(a.exact[1] / a.exact[2] - 3) < 1e-9)
    #expect(a.calories <= 1000 && a.calories >= 1000 - 12)
}

@Test func typingASecondFoodKeepsTheFirstOneTyped() throws {
    let first = try split(pinFoods, [60, 30, 10], "1000", [pin(0, 100, typing: true)])
    #expect(first.rows[0].grams == 100)
    let second = try split(pinFoods, first.exact, "1000", [pin(0, 100), pin(1, 50, typing: true)])
    #expect(Array(gramsOf(second).prefix(2)) == [100, 50])
    #expect(second.rows[2].grams == ((1000.0 - 100 - 100) / 4).rounded(.down)) // all that is left goes to the last
    // Released, the first food starts from the grams it shows and shares in what changes after.
    #expect(gramsOf(try split(pinFoods, second.exact, "1000", [pin(1, 50)])) == gramsOf(second))
    let more = try split(pinFoods, second.exact, "1300", [pin(1, 50)])
    #expect(more.rows[1].grams == 50)
    #expect(more.rows[0].grams > 100 && more.rows[2].grams > second.rows[2].grams)
    #expect(more.calories <= 1300 && more.calories >= 1290)
}

@Test func keepingAFoodAtTheGramsItShowsChangesNothing() throws {
    let free = try split(pinFoods, [60, 30, 10], "1000")
    for k in 0..<3 {
        let kept = try split(pinFoods, free.exact, "1000", [pin(k, free.rows[k].grams)])
        // Held at the whole grams shown, the others may differ by the part of a gram that was cut off.
        #expect(kept.rows[k].grams == free.rows[k].grams)
        for (j, r) in kept.rows.enumerated() { #expect(abs(r.grams - free.rows[j].grams) <= 1, "pin \(k), food \(j)") }
    }
}

@Test func theFoodBeingTypedIsCutToWhatFitsBesideTheOtherPins() throws {
    // 500 kcal held by the first food; the second may take 250 g (500 kcal) and no more.
    let a = try split(pinFoods, [60, 30, 10], "1000", [pin(0, 500), pin(1, 9999, typing: true)])
    #expect(gramsOf(a) == [500, 250, 0])
    #expect(a.calories == 1000)
    // The same two pins with neither being typed are scaled together instead.
    #expect(try split(pinFoods, [60, 30, 10], "1000", [pin(0, 500), pin(1, 9999)]).calories <= 1000)
    // Pins that already use the whole budget leave nothing for the one typed.
    #expect(gramsOf(try split(pinFoods, [60, 30, 10], "1000", [pin(0, 1000), pin(2, 40, typing: true)])) == [1000, 0, 0])
}

@Test func loweringTheCaloriesUnderThePinsScalesThePinsDownTogether() throws {
    let a = try split(pinFoods, [60, 30, 10], "1000", [pin(0, 600), pin(1, 300)]) // 1200 kcal held
    #expect(gramsOf(a) == [500, 250, 0]) // times 1000/1200
    #expect(a.calories == 1000)
    // A pin alone over the budget is cut to what fits, before the others are scaled.
    let b = try split(pinFoods, [60, 30, 10], "100", [pin(2, 100), pin(0, 10)])
    #expect(b.calories <= 100)
    #expect(b.rows[2].grams <= 25)
    // The pinned grams the screen keeps are the scaled ones: asking again with them changes nothing.
    #expect(gramsOf(try split(pinFoods, a.exact, "1000", [pin(0, a.rows[0].grams), pin(1, a.rows[1].grams)])) == gramsOf(a))
}

@Test func everythingHeldNothingIsRefilledAndTheCaloriesStillUnusedAreTold() throws {
    let all = [pin(0, 100), pin(1, 100), pin(2, 100)]
    let a = try split(pinFoods, [60, 30, 10], "1000", all)
    #expect(gramsOf(a) == [100, 100, 100])
    #expect(a.calories == 700 && a.unused == 300 && a.showUnused)
    // Under 1 kcal is not worth saying.
    let b = try split(pinFoods, [60, 30, 10], "700.5", all)
    #expect(b.unused == 0 && !b.showUnused)
    // One kcal is.
    #expect(try split(pinFoods, [1, 1, 1], "701", all).showUnused)
    // Foods left to refill that have no calories are not refilled either.
    let w = try split([pinFoods[0], food(0)], [1, 40], "500", [pin(0, 100)])
    #expect(gramsOf(w) == [100, 40])
    #expect(w.unused == 400 && w.showUnused)
}

@Test func aFoodWithNoCaloriesKeepsItsGramsWhenOthersArePinnedAndCostsNothing() throws {
    let foods = [food(0), pinFoods[1], food(5)]
    // The grams on screen are the weights once the screen has settled.
    #expect(gramsOf(try split(foods, [300, 100, 100], "600", [pin(1, 100)])) == [300, 100, 80]) // 400 kcal left for the 5 kcal food
    let b = try split(foods, [300, 100, 100], "1000", [pin(1, 100), pin(2, 100)])
    #expect(b.rows[0].grams == 300)
    #expect(b.calories == 700)
    // Pinned, it holds too, and a pin of it is not cut to what the calories allow.
    let c = try split(foods, [300, 100, 100], "1000", [pin(0, 5000)])
    #expect(c.rows[0].grams == 5000 && c.rows[0].calories == 0)
    #expect(c.calories <= 1000 && c.rows[1].grams > 0)
    // A food left to refill whose weight is 0 still gets its share when the others are held.
    let d = try split(pinFoods, [60, 0, 0], "1000", [pin(0, 100)])
    #expect(d.calories <= 1000 && d.calories >= 990)
    #expect(d.rows[1].grams > 0 && d.rows[2].grams > 0)
}

// MARK: - test/analyze.test.js: the page's pin handling

/// Three foods at 1, 2 and 4 kcal a gram, nothing pinned, as a fresh lookup (`freshFound`).
private func freshFound() -> UseUp.Several {
    UseUp.Several(title: "", foods: [100.0, 200, 400].map { UseUp.Food(name: "", kcal: $0, protein: 0, carbs: 0, fat: 0) }, weights: [60, 30, 10])
}

@Test func aTypedWeightOverWhatFitsIsWhatKeepAndAddActOnWhileTheFieldIsStillFocused() throws {
    var found = freshFound()
    found.type(0, "100", kcalToUse: "1000")
    found.type(1, "5000", kcalToUse: "1000") // cursor stays in this field: no leave, no blur
    let screen = found.answer(kcalToUse: "1000")
    #expect(Array(gramsOf(screen).prefix(2)) == [100, 450]) // 100 + 900 kcal; the second is cut to fit
    found.keep(2, kcalToUse: "1000") // a tap on another row's Keep
    #expect(gramsOf(found.answer(kcalToUse: "1000")) == gramsOf(screen)) // nothing moved, so what Add saves is what was shown
    #expect(found.pins == [0: 100, 1: 450, 2: 0])
    #expect(found.typing == nil)
}

@Test func leavingAFieldStoresWhatFitsBesideTheOtherPins() {
    var found = freshFound()
    found.type(0, "100", kcalToUse: "1000")
    found.type(1, "5000", kcalToUse: "1000")
    #expect(found.pins[1] == 5000) // while typing, the pin is what was typed
    found.leave(kcalToUse: "1000")
    #expect(found.pins == [0: 100, 1: 450])
    #expect(found.typing == nil)
    // The first food is still exactly what was typed.
    #expect(found.answer(kcalToUse: "1000")?.rows[0].grams == 100)
}

@Test func changingTheCaloriesNeverChangesAPinAndThePinsComeBackWhenTheyFitAgain() throws {
    var found = freshFound()
    found.type(0, "100", kcalToUse: "2000")
    found.leave(kcalToUse: "2000")
    found.type(1, "50", kcalToUse: "2000")
    found.leave(kcalToUse: "2000")
    let pins = found.pins
    let straight = try #require(found.answer(kcalToUse: "2500"))
    var typed: [UseUp.Answer] = []
    for kcal in ["2", "25", "250", "2500"] {
        let a = try #require(found.answer(kcalToUse: kcal)) // the page redraws at every key
        #expect(a.calories <= JS.number(kcal), "\(kcal): \(a.calories)")
        typed.append(a)
        #expect(found.pins == pins, "after \(kcal)")
    }
    #expect(typed[3] == straight)
    #expect(Array(gramsOf(straight).prefix(2)) == [100, 50])
    // Lowered, the pins are scaled down together (200 kcal held, 100 to use: half).
    #expect(Array(gramsOf(found.answer(kcalToUse: "100")).prefix(2)) == [50, 25])
}

@Test func anEmptyFieldLetsTheFoodGoATypedZeroKeepsItAtZeroGrams() throws {
    for t in ["", "  ", "-5", "abc", "1e999", "NaN"] { #expect(UseUp.typed(t) == nil, "\(t)") }
    #expect(UseUp.typed("0") == 0)
    #expect(UseUp.typed("12.5") == 12.5)
    var found = freshFound()
    found.type(1, "50", kcalToUse: "1000")
    #expect(found.pins == [1: 50])
    found.type(1, "", kcalToUse: "1000")
    #expect(found.pins == [:]) // back in the pool
    #expect(found.typing == 1) // the empty field is left alone until the person leaves it
    found.leave(kcalToUse: "1000")
    #expect(found.typing == nil)
    #expect(found.pins == [:])
    // Let go, it stays at the grams it showed and shares in what changes from here on.
    let freed = try #require(found.answer(kcalToUse: "1000"))
    #expect(freed.rows[1].grams == 50)
    #expect(freed.calories >= 990 && freed.calories <= 1000)
    found.type(1, "0", kcalToUse: "1000")
    #expect(found.pins == [1: 0])
    #expect(found.answer(kcalToUse: "1000")?.rows[1].grams == 0)
    found.type(1, "-5", kcalToUse: "1000")
    #expect(found.pins == [:])
    // Keep toggles: kept at the grams shown, then let go.
    let shown = try #require(found.answer(kcalToUse: "1000")).rows[2].grams
    found.keep(2, kcalToUse: "1000")
    #expect(found.pins == [2: shown])
    found.keep(2, kcalToUse: "1000")
    #expect(found.pins == [:])
}

// MARK: - test/analyze.test.js: two foods

/// Two foods at these calories per 100 g, each with 10 g protein, 20 g carbs and 5 g fat (`twoFound`).
private func twoFound(_ kcals: [Double], _ weights: [Double] = [60, 40]) -> UseUp.Several {
    UseUp.Several(title: "", foods: kcals.map { UseUp.Food(name: "", kcal: $0, protein: 10, carbs: 20, fat: 5) }, weights: weights)
}

@Test func twoFoodsTypingKeepAndClearingWorkAsTheyDoForThree() throws {
    var found = twoFound([200, 540], [1, 1])
    #expect(gramsOf(found.answer(kcalToUse: "740")) == [100, 100])
    found.type(1, "50", kcalToUse: "740") // the second held; the first refills
    #expect(found.pins == [1: 50])
    #expect(gramsOf(found.answer(kcalToUse: "740")) == [235, 50]) // 740 - 270 = 470 kcal at 2 a gram
    found.type(1, "5000", kcalToUse: "740") // more than fits, still focused: cut to what fits
    #expect(gramsOf(found.answer(kcalToUse: "740")) == [0, 137])
    found.leave(kcalToUse: "740")
    #expect(found.pins[1] == 137)
    found.keep(1, kcalToUse: "740") // let it go
    #expect(found.pins == [:])
    found.type(0, "10", kcalToUse: "740")
    found.leave(kcalToUse: "740")
    found.type(1, "10", kcalToUse: "740")
    found.leave(kcalToUse: "740") // both held, far below the calories: the unused line shows
    let both = try #require(found.answer(kcalToUse: "740"))
    #expect(gramsOf(both) == [10, 10])
    #expect(both.showUnused)
    #expect(both.unused == 740 - 20 - 54)
    found.keep(1, kcalToUse: "740")
    found.keep(0, kcalToUse: "740")
    #expect(found.pins == [:])
    found.type(0, "", kcalToUse: "740")
    #expect(found.pins == [:])
}

@Test func twoFoodsASliderDragReleasesEveryPinAndGivesTheGramsTheSliderAlwaysGave() {
    let kcals: [Double] = [200, 540]
    let foods = kcals.map { food($0 / 100, 10, 20, 5) }
    var found = twoFound(kcals, [1, 1])
    found.type(0, "30", kcalToUse: "740")
    found.leave(kcalToUse: "740")
    found.keep(1, kcalToUse: "740")
    #expect(found.pins.count == 2)
    found.type(0, "20", kcalToUse: "740") // and the cursor is in a field when the slider moves
    for v: Double in [0, 1, 250, 500, 999, 1000] {
        found.slide(to: v)
        #expect(found.pins == [:], "at \(v)")
        #expect(found.typing == nil)
        // The same position gives the same grams as the page gave before the pins existed for two foods.
        #expect(found.answer(kcalToUse: "740") == UseUp.split(foods, weights: [1000 - v, v], kcalToUse: "740"), "at \(v)")
    }
    found.slide(to: 1000) // one food at 0 g: left out of the saved meal
    #expect(found.answer(kcalToUse: "740")?.rows[0].grams == 0)
    found.slide(to: 0)
    #expect(found.answer(kcalToUse: "740")?.rows[1].grams == 0)
    // Not a number the slider could give is held to its range.
    found.slide(to: 5000)
    #expect(found.weights == [0, 1000])
    found.slide(to: .nan)
    #expect(found.weights == [500, 500])
}

@Test func twoFoodsTypeOneFoodDragTypeAgain() throws {
    var found = twoFound([200, 540], [1, 1])
    found.type(0, "150", kcalToUse: "740")
    found.leave(kcalToUse: "740")
    #expect(gramsOf(found.answer(kcalToUse: "740")) == [150, 81]) // 300 kcal held, 440 left at 5.4 a gram
    found.slide(to: 800)
    #expect(gramsOf(found.answer(kcalToUse: "740")) == gramsOf(UseUp.split([food(2), food(5.4)], weights: [200, 800], kcalToUse: "740")))
    let dragged = gramsOf(found.answer(kcalToUse: "740"))
    found.type(1, "40", kcalToUse: "740") // typing starts from the grams the slider gave
    let typed = try #require(found.answer(kcalToUse: "740"))
    #expect(typed.rows[1].grams == 40)
    #expect(typed.calories <= 740)
    #expect(gramsOf(typed) != dragged)
    // The thumb follows what the fields show, whatever moved them.
    let g = gramsOf(typed)
    #expect(found.sliderAt(kcalToUse: "740", current: 123) == JS.round(1000 * g[1] / (g[0] + g[1])))
}

@Test func twoFoodsTheSliderValueAfterAnyChangeMatchesTheShownGrams() {
    var found = twoFound([200, 540], [1, 1])
    #expect(found.sliderAt(kcalToUse: "740", current: 77) == 500) // 100 g and 100 g
    found.type(0, "300", kcalToUse: "740") // 600 kcal held, 140 left: 25 g of the second
    #expect(gramsOf(found.answer(kcalToUse: "740")) == [300, 25])
    #expect(found.sliderAt(kcalToUse: "740", current: 77) == JS.round(1000.0 * 25 / 325))
    // Under a gram's worth of calories: both 0 g, the thumb stays.
    #expect(gramsOf(found.answer(kcalToUse: "1")) == [0, 0])
    #expect(found.sliderAt(kcalToUse: "1", current: 321) == 321)
    // No calories to count at all: no answer, the thumb stays.
    #expect(twoFound([0, 0]).sliderAt(kcalToUse: "500", current: 654) == 654)
    // A zero-calorie food as one of the two: it keeps its weight as grams once the other is held.
    var water = twoFound([0, 540], [200, 100])
    #expect(gramsOf(water.answer(kcalToUse: "540")) == [200, 100]) // 200 g of water costs nothing
    water.type(1, "50", kcalToUse: "540")
    #expect(gramsOf(water.answer(kcalToUse: "540")) == [200, 50])
    #expect(water.sliderAt(kcalToUse: "540", current: 0) == 200)
}

// MARK: - test/use-up-page.test.js: the screen driven a key at a time

/// A food of a lookup's answer, after `fitLookup` (whose shares these already are).
private func lookupFood(_ name: String, _ kcal: Double, _ protein: Double, _ carbs: Double, _ fat: Double, _ unitPlural: String, _ unitG: Double) -> UseUp.Food {
    UseUp.Food(name: name, kcal: kcal, protein: protein, carbs: carbs, fat: fat, unitPlural: unitPlural, unitG: unitG)
}

private let ice = lookupFood("Cherry ice cream", 200, 3.5, 24, 11, "scoops", 66)
private let nutella = lookupFood("Nutella", 540, 6, 58, 31, "tablespoons", 18.5)

/// What one step should leave on a screen of two or more foods (`shows`): each grams field (as typed, for
/// the one with the cursor), each food's calories, which are kept, the total row, the unused line and the
/// slider's thumb.
private struct Shows {
    var grams: [String]
    var kcal: [Double]
    var keep: [Bool]
    var total: [Double]
    var thumb: Double?
    var unused: Double?
}

/// "Use up what's left" of several foods as test/use-up-page.test.js drives the page: typed a key at a
/// time, the field with the cursor left (its blur, `leave`) when the cursor moves to another field, a tap
/// that leaves the cursor where it was, and the slider's thumb set from the grams after every change but a
/// drag of it.
private struct Walk {
    enum Field: Equatable { case grams(Int), calories }

    var found: UseUp.Several
    var kcal: String
    var focused: Field?
    var fields: [String]
    var thumb: Double = 500

    init(title: String, foods: [UseUp.Food], shares: [Double], left: Double) {
        found = UseUp.Several(title: title, foods: foods, weights: shares)
        kcal = JS.string(left)
        fields = Array(repeating: "", count: foods.count)
        refresh()
    }

    mutating func refresh(sliding: Bool = false) {
        for (i, row) in found.shown(kcalToUse: kcal).rows.enumerated() {
            if let text = row.field { fields[i] = text } // the field being typed in is left as typed
        }
        if found.foods.count == 2 && !sliding { thumb = found.sliderAt(kcalToUse: kcal, current: thumb) }
    }

    mutating func focus(_ field: Field) {
        if focused == field { return }
        leave()
        focused = field
    }

    mutating func leave() {
        let wasGrams = typingField != nil
        focused = nil
        if wasGrams {
            found.leave(kcalToUse: kcal)
            refresh()
        }
    }

    /// The grams field with the cursor, if the cursor is in one.
    var typingField: Int? {
        if case .grams(let i)? = focused { return i }
        return nil
    }

    mutating func typeGrams(_ i: Int, _ text: String) {
        focus(.grams(i))
        var value = ""
        for key in text {
            value.append(key)
            fields[i] = value
            found.type(i, value, kcalToUse: kcal)
            refresh()
        }
    }

    mutating func typeCalories(_ text: String) {
        focus(.calories)
        var value = ""
        for key in text {
            value.append(key)
            kcal = value
            refresh()
        }
    }

    mutating func clear(_ i: Int) {
        focus(.grams(i))
        fields[i] = ""
        found.type(i, "", kcalToUse: kcal)
        refresh()
    }

    mutating func keep(_ i: Int) {
        found.keep(i, kcalToUse: kcal)
        refresh()
    }

    mutating func drag(_ v: Double) {
        thumb = v
        found.slide(to: v)
        refresh(sliding: true)
    }

    func check(_ want: Shows, _ why: String) {
        let shown = found.shown(kcalToUse: kcal)
        #expect(fields == want.grams, "\(why): each food's grams")
        #expect(shown.rows.map(\.calories) == want.kcal, "\(why): each food's calories")
        #expect(shown.rows.map(\.kept) == want.keep, "\(why): which foods are kept")
        #expect(shown.rows.map(\.keepWord) == want.keep.map { $0 ? "✓ Keep" : "Keep" }, "\(why): the Keep buttons' words")
        #expect([shown.totalGrams, shown.totalCalories] == want.total, "\(why): the total row")
        #expect(shown.unused == want.unused, "\(why): the unused line")
        let slider: Double? = found.foods.count == 2 ? thumb : nil
        #expect(slider == want.thumb, "\(why): the slider")
        expectAddSavesWhatIsShown(why)
    }

    /// Add, tapped now, saves what the screen shows (`addSavesWhatIsShown`).
    func expectAddSavesWhatIsShown(_ why: String) {
        let shown = found.shown(kcalToUse: kcal)
        guard let items = found.items(kcalToUse: kcal) else {
            Issue.record("\(why): Add sends no meal")
            return
        }
        for it in items {
            #expect(it.grams.map { $0 >= 1 && $0 == $0.rounded(.down) } == true, "\(why): \(it.name) at \(String(describing: it.grams)) g")
            #expect(it.portion == "\(JS.string(it.grams ?? 0)) g", "\(why)")
        }
        // A food at 0 g is left out; the others are saved in the order shown.
        let names = found.foods.map(\.name)
        let savedNames = names.filter { n in items.contains { $0.name == n } }
        #expect(items.map(\.name) == savedNames, "\(why): the foods, in order")
        for (i, name) in names.enumerated() {
            let it = items.first { $0.name == name }
            // The field with the cursor shows what was typed, which may be more than fits.
            if i != typingField { #expect(fields[i] == JS.string(it?.grams ?? 0), "\(why): the grams of \(name)") }
            #expect(shown.rows[i].calories == (it?.calories ?? 0), "\(why): the calories of \(name)")
        }
        func sum(_ key: KeyPath<MealBody.Item, Double>) -> Double { items.reduce(0) { $0 + $1[keyPath: key] } }
        let gramsSaved = items.reduce(0.0) { $0 + ($1.grams ?? 0) }
        let caloriesSaved = sum(\.calories)
        #expect([shown.totalGrams, shown.totalCalories] == [gramsSaved, caloriesSaved], "\(why): the total row")
        let p = JS.string(Numbers.round1(sum(\.proteinG)))
        let c = JS.string(Numbers.round1(sum(\.carbsG)))
        let f = JS.string(Numbers.round1(sum(\.fatG)))
        #expect(shown.macros == "Protein \(p) g, carbs \(c) g, fat \(f) g.", "\(why): the macros")
    }
}

@Test func oneFoodCaloriesToUseTheLabelsCaloriesAndGramsAndTheNameAndAddSavesWhatTheScreenShows() throws {
    var one = UseUp.One(name: "Peanut butter", kcal: "588", grams: "100", protein: 25, carbs: 20, fat: 50, unitPlural: "tablespoons", unitG: 16)
    var kcal = "500"
    func shows(_ grams: Double, _ name: String, _ calories: Double, _ detail: String, _ why: String) throws {
        let a = try #require(one.answer(kcalToUse: kcal), "\(why)")
        #expect(a.grams == grams && a.calories == calories, "\(why)")
        #expect(one.ofName == " of \(name)", "\(why)")
        #expect(one.detail(a, calories: JS.string(a.calories)) == detail, "\(why)")
        #expect(one.canAdd(kcalToUse: kcal), "\(why)")
        // Add saves one food, named as Food name trimmed, at the grams and calories shown.
        let it = MealBody.Item(name: JS.trim(name), portion: "\(JS.string(grams)) g", grams: grams, calories: calories, proteinG: a.proteinG, carbsG: a.carbsG, fatG: a.fatG)
        #expect(one.items(kcalToUse: kcal) == [it], "\(why)")
        #expect(one.title == JS.trim(name), "\(why)")
        #expect(detail.hasSuffix(" Protein \(JS.string(it.proteinG)) g, carbs \(JS.string(it.carbsG)) g, fat \(JS.string(it.fatG)) g."), "\(why)")
    }
    // 85 g at 5.88 kcal a gram.
    try shows(85, "Peanut butter", 500, "That is 500 kcal, about 3 oz, or 5.3 tablespoons at 16 g each. Protein 21.3 g, carbs 17 g, fat 42.5 g.", "opened")
    kcal = "300"
    try shows(51, "Peanut butter", 300, "That is 300 kcal, about 1.8 oz, or 3.2 tablespoons at 16 g each. Protein 12.8 g, carbs 10.2 g, fat 25.5 g.", "Calories to use")
    // A label's numbers over the AI's: 190 kcal in 32 g.
    one.kcal = "190"
    try shows(157, "Peanut butter", 298, "That is 298 kcal, about 5.5 oz, or 9.8 tablespoons at 16 g each. Protein 39.3 g, carbs 31.4 g, fat 78.5 g.", "Calories")
    one.grams = "32"
    try shows(50, "Peanut butter", 297, "That is 297 kcal, about 1.8 oz, or 3.1 tablespoons at 16 g each. Protein 12.5 g, carbs 10 g, fat 25 g.", "in this many grams")
    one.name = "Crunchy peanut butter "
    try shows(50, "Crunchy peanut butter ", 297, "That is 297 kcal, about 1.8 oz, or 3.1 tablespoons at 16 g each. Protein 12.5 g, carbs 10 g, fat 25 g.", "Food name")
}

@Test func twoFoodsTheSliderTypingLeavingCaloriesToUseAndKeep() {
    var w = Walk(title: "Cherry ice cream with Nutella", foods: [ice, nutella], shares: [0.7, 0.3], left: 740)
    // 2 and 5.4 kcal a gram. The thumb is the second food's share of the grams shown, out of 1000.
    w.check(Shows(grams: ["171", "73"], kcal: [342, 394], keep: [false, false], total: [244, 736], thumb: 299), "opened")
    // The thumb stays where it was dragged; the grams are the split at that position.
    w.drag(800)
    w.check(Shows(grams: ["31", "125"], kcal: [62, 675], keep: [false, false], total: [156, 737], thumb: 800), "drag to 800")
    // A typed weight is kept, and the other food fills what is left (740 - 270 = 470 kcal).
    w.typeGrams(1, "50")
    w.check(Shows(grams: ["235", "50"], kcal: [470, 270], keep: [false, true], total: [285, 740], thumb: 175), "type 50 g of Nutella")
    w.leave()
    w.check(Shows(grams: ["235", "50"], kcal: [470, 270], keep: [false, true], total: [285, 740], thumb: 175), "leave the field")
    w.typeCalories("1000")
    w.check(Shows(grams: ["365", "50"], kcal: [730, 270], keep: [false, true], total: [415, 1000], thumb: 120), "type 1000 in Calories to use")
    w.keep(1)
    w.check(Shows(grams: ["365", "50"], kcal: [730, 270], keep: [false, false], total: [415, 1000], thumb: 120), "Keep on Nutella")
    w.keep(0)
    w.check(Shows(grams: ["365", "50"], kcal: [730, 270], keep: [true, false], total: [415, 1000], thumb: 120), "Keep on the ice cream")
    w.typeGrams(0, "400")
    w.check(Shows(grams: ["400", "37"], kcal: [800, 200], keep: [true, false], total: [437, 1000], thumb: 85), "type 400 g of the ice cream")
    // More than fits, with the cursor still in the field: the field keeps what was typed, the rest of the
    // screen shows the 500 g that fit, and Nutella at 0 g is left out of the meal.
    w.typeGrams(0, "5000")
    w.check(Shows(grams: ["5000", "0"], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0), "type 5000 g of the ice cream")
    w.leave()
    w.check(Shows(grams: ["500", "0"], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0), "leave the field")
    // The slider lets go of every kept weight.
    w.drag(250)
    w.check(Shows(grams: ["263", "87"], kcal: [526, 470], keep: [false, false], total: [350, 996], thumb: 250), "drag to 250")
    w.typeCalories("2000")
    w.check(Shows(grams: ["526", "175"], kcal: [1052, 945], keep: [false, false], total: [701, 1997], thumb: 250), "type 2000 in Calories to use")
    w.typeGrams(0, "600")
    w.check(Shows(grams: ["600", "148"], kcal: [1200, 799], keep: [true, false], total: [748, 1999], thumb: 198), "type 600 g of the ice cream")
    // Both kept (moving to the Nutella field leaves the other at 600 g), and 260 kcal no food can take.
    w.typeGrams(1, "100")
    w.check(Shows(grams: ["600", "100"], kcal: [1200, 540], keep: [true, true], total: [700, 1740], thumb: 143, unused: 260), "type 100 g of Nutella")
    // Fewer calories: each kept weight is cut to what 1000 kcal alone allows (the ice cream to 500 g),
    // then both are scaled down together (1000 / 1540).
    w.typeCalories("1000")
    w.check(Shows(grams: ["324", "64"], kcal: [648, 346], keep: [true, true], total: [388, 994], thumb: 165, unused: 6), "type 1000 in Calories to use")
    // Let go, Nutella starts from the 64 g it showed and shares in what is left, while the ice cream goes
    // back to its 600 g, cut to the 500 g that 1000 kcal allows: nothing is left.
    w.keep(1)
    w.check(Shows(grams: ["500", "0"], kcal: [1000, 0], keep: [true, false], total: [500, 1000], thumb: 0), "Keep on Nutella")
}

private let bananaYogurtGranola = [
    lookupFood("Banana", 100, 1.1, 23, 0.3, "", 0), lookupFood("Greek yogurt", 200, 9, 4, 10, "cups", 245), lookupFood("Granola", 400, 10, 64, 15, "", 0),
]

@Test func threeFoodsTypingOverWhatFitsLeavingKeepCaloriesToUseAndClearingAField() {
    var w = Walk(title: "Banana with Greek yogurt and granola", foods: bananaYogurtGranola, shares: [0.5, 0.3, 0.2], left: 1000)
    // 1, 2 and 4 kcal a gram.
    w.check(Shows(grams: ["263", "157", "105"], kcal: [263, 314, 420], keep: [false, false, false], total: [525, 997]), "opened")
    // The other two share the 900 kcal left in the proportions they had.
    w.typeGrams(0, "100")
    w.check(Shows(grams: ["100", "192", "128"], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996]), "type 100 g of Banana")
    w.leave()
    w.check(Shows(grams: ["100", "192", "128"], kcal: [100, 384, 512], keep: [true, false, false], total: [420, 996]), "leave the field")
    // More than fits beside the banana, the cursor still in the field: 450 g is what fits.
    w.typeGrams(1, "5000")
    w.check(Shows(grams: ["100", "5000", "0"], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000]), "type 5000 g of Greek yogurt")
    w.leave()
    w.check(Shows(grams: ["100", "450", "0"], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000]), "leave the field")
    w.keep(2)
    w.check(Shows(grams: ["100", "450", "0"], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000]), "Keep on Granola")
    // Fewer calories: each kept weight is cut to what 500 kcal alone allows (the yogurt to 250 g), then all
    // are scaled down together (500 / 600); more calories bring back what was kept.
    w.typeCalories("500")
    w.check(Shows(grams: ["83", "208", "0"], kcal: [83, 416, 0], keep: [true, true, true], total: [291, 499], unused: 1), "type 500 in Calories to use")
    w.typeCalories("1200")
    w.check(Shows(grams: ["100", "450", "0"], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000], unused: 200), "type 1200 in Calories to use")
    w.keep(2)
    w.check(Shows(grams: ["100", "450", "50"], kcal: [100, 900, 200], keep: [true, true, false], total: [600, 1200]), "Keep on Granola")
    w.keep(0)
    w.check(Shows(grams: ["100", "450", "50"], kcal: [100, 900, 200], keep: [false, true, false], total: [600, 1200]), "Keep on Banana")
    w.typeGrams(2, "60")
    w.check(Shows(grams: ["60", "450", "60"], kcal: [60, 900, 240], keep: [false, true, true], total: [570, 1200]), "type 60 g of Granola")
    // Emptied, the field lets the granola go and is left empty while the cursor is in it.
    w.clear(2)
    w.check(Shows(grams: ["60", "450", ""], kcal: [60, 900, 240], keep: [false, true, false], total: [570, 1200]), "clear the grams of Granola")
    w.leave()
    w.check(Shows(grams: ["60", "450", "60"], kcal: [60, 900, 240], keep: [false, true, false], total: [570, 1200]), "leave the field")
}

@Test func threeFoodsKeepTappedWithTheCursorStillInAGramsFieldKeepsTheWeightThatFit() {
    var w = Walk(title: "Banana with Greek yogurt and granola", foods: bananaYogurtGranola, shares: [0.5, 0.3, 0.2], left: 1000)
    w.check(Shows(grams: ["263", "157", "105"], kcal: [263, 314, 420], keep: [false, false, false], total: [525, 997]), "opened")
    w.typeGrams(0, "100")
    w.leave()
    w.typeGrams(1, "5000")
    w.check(Shows(grams: ["100", "5000", "0"], kcal: [100, 900, 0], keep: [true, true, false], total: [550, 1000]), "type 5000 g of Greek yogurt")
    // No leave step: Keep leaves the field, so the yogurt is kept at the 450 g that fit.
    w.keep(2)
    w.check(Shows(grams: ["100", "450", "0"], kcal: [100, 900, 0], keep: [true, true, true], total: [550, 1000]), "Keep on Granola")
}

@Test func twoFoodsWhoseCaloriesEachRoundedWouldGoOverSaveTheCaloriesTheScreenShows() {
    // 1.5 and 2.5 kcal a gram in equal shares, and 404 kcal: 101 g of each, exactly 151.5 + 252.5 kcal.
    // Each rounded, 152 + 253 is 405, over the 404, so one is taken back. The page's test allows either
    // food; the page itself takes it from the first (read from Node).
    let w = Walk(
        title: "Rice pudding with cheese pizza",
        foods: [lookupFood("Rice pudding", 150, 3.5, 22, 5, "", 0), lookupFood("Cheese pizza", 250, 11, 30, 10, "slices", 107)],
        shares: [0.5, 0.5], left: 404
    )
    w.check(Shows(grams: ["101", "101"], kcal: [151, 253], keep: [false, false], total: [202, 404], thumb: 500), "opened")
    #expect(w.found.shown(kcalToUse: w.kcal).macros == "Protein 14.6 g, carbs 52.5 g, fat 15.2 g.")
}

// ---- not in the JavaScript tests

@Test func theCardOfSeveralFoodsSaysWhatThePageSays() throws {
    let two = UseUp.Several(title: "Title", foods: [ice, nutella], weights: [0.7, 0.3])
    let shown = two.shown(kcalToUse: "740")
    #expect(shown.rows.map(\.field) == ["171", "73"])
    #expect(shown.rows.map(\.measure) == ["about 2.6 scoops", "about 3.9 tablespoons"])
    #expect(shown.macros == "Protein 10.4 g, carbs 83.3 g, fat 41.4 g.")
    #expect(shown.canAdd && !shown.noCalories && shown.unused == nil)
    #expect(two.hint == "A weight you type is kept, and the other food fills what is left. The slider below moves both foods and lets go of any weight you kept.")
    let slider = try #require(two.slider)
    #expect([slider.label, slider.start, slider.end] == ["Split between Cherry ice cream and Nutella", "More Cherry ice cream", "More Nutella"])
    #expect([two.keepLabel(0), two.keepLabel(1)] == ["Keep Cherry ice cream at this weight", "Keep Nutella at this weight"])
    #expect([two.gramsLabel(0), two.gramsLabel(1)] == ["Grams of Cherry ice cream", "Grams of Nutella"])
    #expect(two.sliderAt(kcalToUse: "740", current: 500) == 299)

    let three = UseUp.Several(title: "Title", foods: bananaYogurtGranola, weights: [0.5, 0.3, 0.2])
    let s3 = three.shown(kcalToUse: "1000")
    #expect(s3.rows.map(\.measure) == ["", "about 0.6 cups", ""])
    #expect(s3.macros == "Protein 27.5 g, carbs 134 g, fat 32.3 g.")
    #expect(three.hint == "A weight you type is kept, and the other foods share what is left. Tap Keep to hold a food at the weight it shows.")
    #expect(three.slider == nil)

    let honey = lookupFood("Honey", 304, 0.3, 82, 0, "teaspoons", 7)
    let four = UseUp.Several(title: "Title", foods: bananaYogurtGranola + [honey], weights: [0.4, 0.3, 0.2, 0.1])
    let s4 = four.shown(kcalToUse: "800")
    #expect(s4.rows.map(\.field) == ["152", "114", "76", "38"])
    #expect(s4.rows.map(\.calories) == [152, 228, 304, 116])
    #expect([s4.totalGrams, s4.totalCalories] == [380, 800])
    #expect(s4.rows.map(\.measure) == ["", "about 0.5 cups", "", "about 5.4 teaspoons"])
    #expect(s4.macros == "Protein 19.7 g, carbs 119.4 g, fat 23.3 g.")
    #expect(four.hint == three.hint && four.slider == nil)
}

@Test func foodsWithNoCaloriesAndTooFewCaloriesForAGram() {
    // No calories to count: no answer, every row 0, the line under the rows, no macros, and nothing to add.
    let water = UseUp.Several(
        title: "Water and ice", foods: [lookupFood("Water", 0, 0, 0, 0, "cups", 240), lookupFood("Ice", 0, 0, 0, 0, "", 0)], weights: [0.5, 0.5]
    )
    let none = water.shown(kcalToUse: "500")
    #expect(none.rows.map(\.field) == ["0", "0"] && none.rows.map(\.calories) == [0, 0])
    #expect([none.totalGrams, none.totalCalories] == [0, 0] && none.unused == nil)
    #expect(none.macros == "" && none.noCalories && !none.canAdd)
    #expect(none.rows.map(\.measure) == ["about 0 cups", ""])
    #expect(water.items(kcalToUse: "500") == nil)
    #expect(water.sliderAt(kcalToUse: "500", current: 500) == 500)
    // Under a gram of either: an answer of 0 g, so the macros are said, but nothing to add.
    let tiny = UseUp.Several(title: "Title", foods: [ice, nutella], weights: [0.7, 0.3]).shown(kcalToUse: "1")
    #expect(tiny.rows.map(\.field) == ["0", "0"] && tiny.macros == "Protein 0 g, carbs 0 g, fat 0 g.")
    #expect(!tiny.noCalories && !tiny.canAdd)
    #expect(tiny.rows.map(\.measure) == ["about 0 scoops", "about 0 tablespoons"])
    #expect(UseUp.noCaloriesLine == "These foods have no calories to count.")
    #expect(UseUp.unusedLine("1,260") == "1,260 kcal still unused")
}

@Test func oneFoodsWordsAsThePageWritesThem() throws {
    func one(_ name: String, _ kcal: String, _ grams: String, _ macros: [Double] = [0, 0, 0], plural: String = "", single: String = "", unitG: Double = 0) -> UseUp.One {
        UseUp.One(name: name, kcal: kcal, grams: grams, protein: macros[0], carbs: macros[1], fat: macros[2], unitPlural: plural, unitOne: single, unitG: unitG)
    }
    // name, the food, the calories to use, the grams, the calories as the app writes them, the detail, Add.
    let cases: [(UseUp.One, String, Double, String, String, Bool)] = [
        // A label typed in: no macros, so none are said.
        (one("Crunchy peanut butter", "190", "32"), "500", 84, "499", "That is 499 kcal, about 3 oz.", true),
        // No name: the grams stand alone, and Add is off.
        (one("", "588", "100", [25, 20, 50]), "500", 85, "500", "That is 500 kcal, about 3 oz. Protein 21.3 g, carbs 17 g, fat 42.5 g.", false),
        (one("  ", "588", "100", [25, 0, 0]), "500", 85, "500", "That is 500 kcal, about 3 oz. Protein 21.3 g, carbs 0 g, fat 0 g.", false),
        // A product's serving names one of it, said for exactly 1.
        (one("Cookies", "480", "100", [5, 70, 20], plural: "cookies", single: "cookie", unitG: 11.333333333333334), "54", 11, "53",
         "That is 53 kcal, about 0.4 oz, or 1 cookie at 11.3 g each. Protein 0.6 g, carbs 7.7 g, fat 2.2 g.", true),
        (one("Cookies", "480", "100", [5, 70, 20], plural: "cookies", single: "cookie", unitG: 11.333333333333334), "500", 104, "499",
         "That is 499 kcal, about 3.7 oz, or 9.2 cookies at 11.3 g each. Protein 5.2 g, carbs 72.8 g, fat 20.8 g.", true),
        (one("Jif", "588", "100", [24, 21.9, 51], plural: "servings", single: "serving", unitG: 32), "188", 31, "182",
         "That is 182 kcal, about 1.1 oz, or 1 serving at 32 g each. Protein 7.4 g, carbs 6.8 g, fat 15.8 g.", true),
        // More than a meal holds: 20,000 kcal at most, and each macro 2,000 g at most.
        (one("Olive oil", "884", "100", [0, 0, 100]), "30000", 2262, "19,996", "That is 19,996 kcal, about 79.8 oz. Protein 0 g, carbs 0 g, fat 2000 g.", true),
        (one("Olive oil", "884", "100", [0, 0, 100]), "8", 0, "0", "That is 0 kcal, about 0 oz. Protein 0 g, carbs 0 g, fat 0 g.", false),
        // A macro that is not a number is not one to say.
        (one("Odd", "100", "100", [.nan, 0, 0]), "50", 50, "50", "That is 50 kcal, about 1.8 oz.", true),
    ]
    for (food, kcalToUse, grams, written, detail, canAdd) in cases {
        let a = try #require(food.answer(kcalToUse: kcalToUse), "\(food.name) at \(kcalToUse)")
        #expect(a.grams == grams, "\(food.name) at \(kcalToUse)")
        #expect(food.detail(a, calories: written) == detail, "\(food.name) at \(kcalToUse)")
        #expect(food.canAdd(kcalToUse: kcalToUse) == canAdd, "\(food.name) at \(kcalToUse)")
    }
    #expect(one("", "588", "100").ofName == "" && one("  ", "588", "100").ofName == " of   ")
    // Under 1 g, Add saves no food; with no calories or grams there is no answer at all.
    #expect(one("Olive oil", "884", "100", [0, 0, 100]).items(kcalToUse: "8") == [])
    let empty = one("Crunchy peanut butter", "", "")
    #expect(empty.answer(kcalToUse: "500") == nil && !empty.canAdd(kcalToUse: "500") && empty.items(kcalToUse: "500") == nil)
    #expect(UseUp.One.noAnswer == "Enter the calories and the grams they are in.")
}

@Test func whatTodayOffersToUseUp() {
    // `round(left) > 0`, and "Calories to use" starts at that number.
    #expect(UseUp.offered(left: 0.4) == nil)
    #expect(UseUp.offered(left: -0.4) == nil)
    #expect(UseUp.offered(left: -3) == nil)
    #expect(UseUp.offered(left: 0.5) == 1)
    #expect(UseUp.offered(left: 1196.2) == 1196)
    #expect(UseUp.offered(left: 1196.5) == 1197)
    #expect(UseUp.button(left: "1,196") == "Use up the 1,196 left")
}

@Test func zerosOfBothSignsComeOutAsThePagesDo() throws {
    // Math.min and Math.max order -0 below +0 and pass NaN on, where Swift's min and max do neither.
    #expect(JS.mathMin(-0.0, 0).sign == .minus && JS.mathMin(0, -0.0).sign == .minus)
    #expect(JS.mathMax(-0.0, 0).sign == .plus && JS.mathMax(0, -0.0).sign == .plus)
    #expect(JS.mathMin(.nan, 1).isNaN && JS.mathMin(1, .nan).isNaN && JS.mathMax(.nan, 1).isNaN && JS.mathMax(1, .nan).isNaN)
    #expect(JS.mathMin(-.infinity, 0) == -.infinity && JS.mathMin(1, 2) == 1 && JS.mathMax(1, 2) == 2)
    // A pin typed as "-0" with "-0" to use: the pin's grams stay -0, the unused calories are +0.
    let typedZero = try #require(UseUp.typed("-0"))
    #expect(typedZero.sign == .minus)
    let a = try split([food(2, 1, 1, 1), food(1)], [1, 1], "-0", [pin(0, -0.0)])
    #expect(a.rows[0].grams.sign == .minus && a.exact[0].sign == .minus)
    #expect(a.unused == 0 && a.unused.sign == .plus && !a.showUnused)
    // The slider at -0 or -0.4 rounds to -0 and is held to 0, as +0.
    var two = twoFound([200, 540], [1, 1])
    for v in [-0.0, -0.4, -3] {
        two.slide(to: v)
        #expect(two.weights == [1000, 0] && two.weights[1].sign == .plus, "\(v)")
    }
    two.slide(to: 0.5)
    #expect(two.weights == [999, 1])
    two.slide(to: 999.5)
    #expect(two.weights == [0, 1000])
}

@Test func anIndexThatIsNotAFoodsChangesNothing() {
    // The page is never asked about one; the app does nothing rather than stop.
    var found = freshFound()
    found.type(1, "50", kcalToUse: "1000")
    let before = found
    found.type(3, "10", kcalToUse: "1000")
    found.type(-1, "10", kcalToUse: "1000")
    found.keep(7, kcalToUse: "1000")
    #expect(found == before)
    // A pin out of range is passed over by the split itself, as the page's is.
    #expect(UseUp.split(pinFoods, weights: [60, 30, 10], kcalToUse: "1000", pins: [pin(3, 100), pin(-1, 5)]) == UseUp.split(pinFoods, weights: [60, 30, 10], kcalToUse: "1000"))
}

@Test func aLoneCommaTypedIsTheDecimalPointAsInEveryNumberTheAppReads() throws {
    // The page's own functions, which UseUp.typed and UseUp.split keep, read "12,5" as no number.
    #expect(UseUp.typed("12,5") == nil)
    #expect(UseUp.split(pinFoods, weights: [60, 30, 10], kcalToUse: "1000,5")?.calories == 0)
    // Several reads each text through Numbers.withPoint first: the grams typed and the calories to use.
    var found = freshFound()
    found.type(1, "12,5", kcalToUse: "1000")
    #expect(found.pins == [1: 12.5])
    #expect(found.answer(kcalToUse: "740,5") == found.answer(kcalToUse: "740.5"))
    #expect(found.shown(kcalToUse: "740,5") == found.shown(kcalToUse: "740.5"))
    #expect(found.items(kcalToUse: "740,5") == found.items(kcalToUse: "740.5"))
    // A comma is never a thousands separator: "1,500" is 1.5, as everywhere in the app.
    var big = freshFound()
    big.type(0, "1,500", kcalToUse: "2000")
    #expect(big.pins == [0: 1.5])
    // One reads its calories, its grams and the calories to use the same way: a label's 190 kcal in 32,5 g.
    func label(_ kcal: String, _ grams: String) -> UseUp.One {
        UseUp.One(name: "Crunchy peanut butter", kcal: kcal, grams: grams, protein: 0, carbs: 0, fat: 0)
    }
    let comma = try #require(label("190", "32,5").answer(kcalToUse: "500"))
    #expect(comma == label("190", "32.5").answer(kcalToUse: "500"))
    #expect(comma.grams == 85) // 500 kcal at 190 / 32.5 a gram
    #expect(label("190,5", "32").answer(kcalToUse: "500") == label("190.5", "32").answer(kcalToUse: "500"))
    #expect(label("190", "32").answer(kcalToUse: "500,5") == label("190", "32").answer(kcalToUse: "500.5"))
    #expect(label("190", "32,5").canAdd(kcalToUse: "500"))
    #expect(label("190", "32,5").items(kcalToUse: "500") == label("190", "32.5").items(kcalToUse: "500"))
}
