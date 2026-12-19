import SnapLogCore
import Testing

// The split of "Use up the N left" (#31, C2a) run on seeded inputs and compared with the page's own
// answers as digests. Scripts/use-up-digests.mjs runs public/app.js's useUpSplit and pins block on the
// same inputs, built by the same generator in the same order, and prints the page's digests; after a
// change to the page's split or pins, run it and paste them here (test/ios-core-digests.test.js, in
// npm test, fails while they differ). Each line writes out a whole answer, the unrounded grams included,
// so a port that gives any other number on these inputs fails. A port that adds in another order can
// still pass where the order gives the same Doubles on these inputs, so the Swift keeps the page's order.
//
// The first six sets are the seeded tests of test/analyze.test.js, each with the rules it checks; the
// last two are the script's own: odd inputs, and walks over two to four foods.

/// The JavaScript tests' generator (`seeded`): the next number in [0, 1).
private struct Seeded {
    var seed: UInt64
    init(_ seed: UInt64) { self.seed = seed }
    mutating func next() -> Double {
        seed = (seed * 1664525 + 1013904223) % 4294967296
        return Double(seed) / 4294967296
    }
    /// `Math.floor(rnd() * n)`.
    mutating func below(_ n: Int) -> Int { Int((next() * Double(n)).rounded(.down)) }
    /// `list[Math.floor(rnd() * list.length)]`.
    mutating func pick<T>(_ list: [T]) -> T { list[below(list.count)] }
}

/// FNV-1a, 32 bits, over the UTF-8 of the text.
private func fnv(_ text: String) -> UInt32 {
    var h: UInt32 = 2166136261
    for b in text.utf8 { h = (h ^ UInt32(b)) &* 16777619 }
    return h
}

/// Compares each block's digest with the page's, and prints the first block that differs, to set beside
/// `node ios/Packages/SnapLogCore/Scripts/use-up-digests.mjs <set> <block>`.
private func expectDigests(_ name: String, _ lines: [String], blockSize: Int, _ want: [UInt32]) {
    var digests: [UInt32] = []
    for start in stride(from: 0, to: lines.count, by: blockSize) {
        digests.append(fnv(lines[start..<min(start + blockSize, lines.count)].joined(separator: "\n")))
    }
    #expect(digests.count == want.count)
    for (i, (got, expected)) in zip(digests, want).enumerated() where got != expected {
        Issue.record("\(name): block \(i) differs from the page")
        print("---- \(name) block \(i)\n" + lines[(i * blockSize)..<min((i + 1) * blockSize, lines.count)].joined(separator: "\n"))
        return
    }
}

private func s(_ x: Double) -> String { JS.string(x) }

/// An answer written out as the script writes it: each row, the exact grams, the totals, what is unused
/// and whether it is said.
private func line(_ a: UseUp.Answer?) -> String {
    guard let a else { return "null" }
    let rows = a.rows.map { "\(s($0.grams))/\(s($0.calories))/\(s($0.proteinG))/\(s($0.carbsG))/\(s($0.fatG))" }.joined(separator: ",")
    return "\(rows) [\(a.exact.map(s).joined(separator: ","))] \(s(a.grams)) \(s(a.calories)) \(s(a.proteinG)) \(s(a.carbsG)) \(s(a.fatG)) \(s(a.unused)) \(a.showUnused)"
}

/// The state of several foods as the script writes it: the weights, the pins in order, the food typed.
private func state(_ found: UseUp.Several) -> String {
    let pins = found.pins.keys.sorted().map { "\($0):\(s(found.pins[$0]!))" }.joined(separator: ",")
    return "\(found.weights.map(s).joined(separator: ",")) {\(pins)} \(found.typing.map { String($0) } ?? "-1")"
}

/// `checkAnswer`: what POST /api/meals needs of each saved item, and what the day's total must obey.
/// Nil when it holds, else what broke.
private func broken(_ a: UseUp.Answer, _ kcalToUse: Double) -> String? {
    let budget = Swift.min(kcalToUse, 20000)
    if !(a.calories <= budget) { return "\(a.calories) kcal over \(budget)" }
    if a.rows.reduce(0, { $0 + $1.calories }) != a.calories { return "the rows do not add up" }
    for r in a.rows {
        if !(r.grams == r.grams.rounded(.down) && r.grams >= 0 && r.grams <= 20000) { return "grams \(r.grams)" }
        if !(r.calories == r.calories.rounded(.down) && r.calories >= 0 && r.calories <= 20000) { return "calories \(r.calories)" }
        for m in [r.proteinG, r.carbsG, r.fatG] where !(m.isFinite && m >= 0 && m <= 2000) { return "macro \(m)" }
    }
    return nil
}

/// Records the first input of a set that broke a rule, and no more.
private struct Rules {
    let set: String
    private(set) var failed = false
    init(_ set: String) { self.set = set }
    mutating func check(_ ok: Bool, _ why: @autoclosure () -> String) {
        guard !ok, !failed else { return }
        failed = true
        Issue.record("\(set): \(why())")
    }
}

// test/analyze.test.js's random foods: calories per gram, macros per 100 g.
private let kcals: [Double] = [0, 0.4, 3, 52, 207, 539, 588, 884]
private func randomFoods(_ r: inout Seeded, _ n: Int) -> [UseUp.SplitFood] {
    var foods: [UseUp.SplitFood] = []
    for _ in 0..<n {
        let k = kcals[r.below(kcals.count)]
        let perGram = k / 100 * (r.next() < 0.2 ? 1 + r.next() : 1)
        foods.append(UseUp.SplitFood(perGram: perGram, protein: r.next() * 100, carbs: r.next() * 100, fat: r.next() * 100))
    }
    return foods
}
private let budgets: [Double] = [0, 0.5, 1, 7.5, 100.5, 250, 612.7, 2000, 19999.5, 30000]

@Test func theSplitAcrossFoodsIsThePagesOverTwentyThousandRandomInputs() {
    // "split of calories across foods never goes over what is left, over many random inputs"
    var r = Seeded(7)
    var rules = Rules("free")
    var lines: [String] = []
    var answered = 0
    for _ in 0..<20000 {
        let n = 1 + r.below(4)
        let foods = randomFoods(&r, n)
        var weights: [Double] = []
        for _ in 0..<n { weights.append(r.next() < 0.15 ? 0 : r.next() * 1000) }
        let kcal = budgets[r.below(10)] + (r.next() < 0.5 ? 0 : r.next() * 100)
        let free = UseUp.split(foods, weights: weights, kcalToUse: s(kcal))
        if let free {
            answered += 1
            rules.check(broken(free, kcal) == nil, "free \(broken(free, kcal) ?? "")")
        }
        // And with one food held at the grams typed, even more than fits.
        let pin = UseUp.Pin(index: r.below(n), grams: [0, 1, 37.9, 120, 5000, 1e6][r.below(6)])
        let pinned = UseUp.split(foods, weights: weights, kcalToUse: s(kcal), pins: [pin])
        if let pinned {
            rules.check(broken(pinned, kcal) == nil, "pinned \(broken(pinned, kcal) ?? "")")
            rules.check(pinned.rows[pin.index].grams <= pin.grams.rounded(.down), "pinned over the pin")
        } else {
            rules.check(false, "pinned has no answer")
        }
        lines.append("\(line(free)) | \(line(pinned))")
    }
    #expect(answered > 10000, "most of the random inputs had calories to count")
    #expect(lines.filter { $0.contains("null") }.count == 993)
    expectDigests("free", lines, blockSize: 1000, [
        0x4A2E76DB, 0x07036462, 0xC85D091E, 0x7E780220, 0x1C6A22F7, 0x3DEF318B, 0xF2908C14, 0xA459956E, 0x3A02170D, 0xC52F24C8,
        0xDD46F120, 0x9D3074CC, 0xDBA3C206, 0x58839121, 0x42997AB3, 0x6725B507, 0xBF1DF2BD, 0x303AA92D, 0x5B839277, 0x509AF504,
    ])
}

@Test func oneFoodGivesWhatUseUpAlwaysGave() {
    // "one food gives exactly what 'Use up the N left' always gave"
    var r = Seeded(11)
    var rules = Rules("one")
    var lines: [String] = []
    for _ in 0..<2000 {
        let kcal = (r.next() * 3000).rounded(.down)
        let perGram = kcals[1 + r.below(7)] / 100
        let food = UseUp.SplitFood(perGram: perGram, protein: r.next() * 100, carbs: r.next() * 100, fat: r.next() * 100)
        let a = UseUp.split([food], weights: [1], kcalToUse: s(kcal))
        // The sum as it was written before foods could be several.
        let grams = Swift.min((Swift.min(kcal, 20000) / perGram).rounded(.down), 20000)
        func most(_ n: Double) -> Double { Swift.min(JS.round(n * (grams / 100) * 10) / 10, 2000) }
        if let a {
            rules.check(
                [a.grams, a.calories, a.proteinG, a.carbsG, a.fatG] == [grams, JS.round(grams * perGram), most(food.protein), most(food.carbs), most(food.fat)],
                "\(kcal) \(food)"
            )
            let rows = a.rows.map { [$0.grams, $0.calories, $0.proteinG, $0.carbsG, $0.fatG] }
            rules.check(rows == [[a.grams, a.calories, a.proteinG, a.carbsG, a.fatG]], "rows \(kcal)")
        } else {
            rules.check(false, "no answer at \(kcal)")
        }
        lines.append(line(a))
    }
    expectDigests("one", lines, blockSize: 1000, [0x7C8831E7, 0xC2342170])
}

@Test func aLeftoverOfRoundingIsNotToldWhenFoodsAreBeingRefilled() {
    // "a leftover of rounding is not told when foods are being refilled"
    var r = Seeded(5)
    var rules = Rules("rounding")
    var lines: [String] = []
    var seen = 0
    for _ in 0..<20000 {
        let n = 2 + r.below(3)
        let foods = randomFoods(&r, n)
        var weights: [Double] = []
        for _ in 0..<n { weights.append(1 + r.next() * 1000) }
        let kcal = (r.next() * 4000).rounded(.down) + r.next()
        var pins: [UseUp.Pin] = []
        for k in 0..<n {
            if r.next() < 0.3 { pins.append(UseUp.Pin(index: k, grams: (r.next() * 300).rounded(.down))) }
        }
        let a = UseUp.split(foods, weights: weights, kcalToUse: s(kcal), pins: pins)
        lines.append(line(a))
        guard let a, a.grams != 0 else { continue }
        let refilled = foods.indices.filter { k in foods[k].perGram > 0 && !pins.contains { $0.index == k } }
        // Only where the pins fit as given and no food hit the 20,000 g ceiling.
        let held = pins.reduce(0) { $0 + $1.grams * foods[$1.index].perGram }
        if refilled.isEmpty || held > kcal || a.rows.contains(where: { $0.grams >= 20000 }) { continue }
        seen += 1
        rules.check(!a.showUnused, "\(kcal): \(a.unused) unused is told")
    }
    #expect(seen > 5000, "\(seen)")
    #expect(lines.filter { $0.contains("null") }.count == 60)
    expectDigests("rounding", lines, blockSize: 1000, [
        0xAAF232BB, 0x1DA5996B, 0x3A951000, 0xA58D0E60, 0xE156F72D, 0x1B98FA34, 0x977A582C, 0xC4385982, 0x507E983A, 0xB68977B5,
        0x76688042, 0xF70D06D5, 0x54F260B1, 0xEC609DA7, 0x806733F2, 0xAB5D79D5, 0x9BAA4AB0, 0xE45A7685, 0xE85BFA35, 0xE86647ED,
    ])
}

@Test func randomSetsOfPinsAreThePagesAndNeverGoOverTheCalories() {
    // "random sets of pins never go over the calories, over many random inputs"
    var r = Seeded(23)
    var rules = Rules("pins")
    var lines: [String] = []
    for _ in 0..<25000 {
        let n = 3 + r.below(2)
        let foods = randomFoods(&r, n)
        var weights: [Double] = []
        for _ in 0..<n { weights.append(r.next() < 0.2 ? 0 : r.next() * 1000) }
        let kcal = budgets[r.below(10)] + (r.next() < 0.5 ? 0 : r.next() * 100)
        let typed = r.next() < 0.6 ? r.below(n) : -1
        var pins: [UseUp.Pin] = []
        for k in 0..<n {
            let coin = r.next() < 0.5
            guard coin || k == typed else { continue }
            let free = r.next() * 800 // the list's last entry is drawn before the pick
            pins.append(UseUp.Pin(index: k, grams: [0, 1, 37.9, 120, 5000, 1e6, free][r.below(7)], typing: k == typed))
        }
        let a = UseUp.split(foods, weights: weights, kcalToUse: s(kcal), pins: pins)
        lines.append(line(a))
        guard let a else {
            rules.check(pins.isEmpty, "only a free split with no calories to count has no answer")
            continue
        }
        rules.check(broken(a, kcal) == nil, broken(a, kcal) ?? "")
        for v in [a.unused] + a.exact { rules.check(v.isFinite && v >= 0, "\(v)") }
        for p in pins { rules.check(a.rows[p.index].grams <= p.grams.rounded(.down), "over a pin") }
    }
    #expect(lines.filter { $0.contains("null") }.count == 13)
    expectDigests("pins", lines, blockSize: 1000, [
        0x86E59D65, 0x89948D6B, 0xC47D73B4, 0x94E38F4B, 0x622B6B2F, 0x0F428D09, 0x758A3248, 0xD1885AF4, 0x6DB27A30, 0x43D2E967,
        0x44930577, 0x81377621, 0x0684B306, 0x918A8C5C, 0xD99CC21E, 0x4444FB1A, 0xB53F303D, 0x4F90B70C, 0x1D941907, 0x863E9456,
        0x0844F8C0, 0x91D3F8BE, 0x44B8EDC6, 0xBBB18049, 0xAE6A329A,
    ])
}

/// Two foods at these calories per 100 g, each with 10 g protein, 20 g carbs and 5 g fat (`twoFound`).
private func twoFound(_ kcals: [Double], _ weights: [Double] = [60, 40]) -> UseUp.Several {
    UseUp.Several(title: "", foods: kcals.map { UseUp.Food(name: "", kcal: $0, protein: 10, carbs: 20, fat: 5) }, weights: weights)
}

@Test func theSliderOfTwoFoodsReadsBackWhatItWasSetToAsThePageDoes() {
    // "two foods: the slider reads back what it was set to, to within the whole grams the screen shows"
    var rules = Rules("slider")
    var lines: [String] = []
    for kcal in ["100", "740", "2000", "19999", "30000"] {
        for pair: [Double] in [[200, 540], [588, 207], [52, 884], [3, 539], [100, 100]] {
            var found = twoFound(pair)
            for v in 0...1000 {
                found.slide(to: Double(v))
                let a = found.answer(kcalToUse: kcal)
                let back = found.sliderAt(kcalToUse: kcal, current: -1)
                lines.append("\(line(a)) \(s(back))")
                guard let a, a.grams != 0 else {
                    rules.check(back == -1, "\(kcal) \(pair) v=\(v): \(back)")
                    continue
                }
                // A food cut at the 20,000 g cap no longer has the share asked for.
                if a.rows.contains(where: { $0.grams == 20000 }) {
                    rules.check(back >= 0 && back <= 1000, "\(kcal) \(pair) v=\(v): \(back)")
                    continue
                }
                let tolerance = 1 + (1000 / a.grams).rounded(.up)
                rules.check(back == back.rounded(.down) && abs(back - Double(v)) <= tolerance, "\(kcal) \(pair) v=\(v) back=\(back) tol=\(tolerance)")
                if a.grams >= 2000 { rules.check(abs(back - Double(v)) <= 1, "\(kcal) \(pair) v=\(v) back=\(back)") }
            }
        }
    }
    #expect(!lines.contains { $0.hasPrefix("null") })
    expectDigests("slider", lines, blockSize: 1001, [
        0x442F0173, 0x3E95874C, 0xFBE35B50, 0x1B8C974B, 0xE2FBDFF4, 0xADDD570A, 0x87F909A2, 0xA4EB060E, 0x1B0F29B3, 0x51744DFE,
        0xBC7F8ED9, 0x6C053DD5, 0x22F7C77C, 0xE1343731, 0xD1C594B2, 0xD8F2480E, 0x76130712, 0x23BF3E9B, 0x324C79BC, 0x918230C5,
        0xE2C5DE72, 0xB2C9D55A, 0xA81C8BB3, 0xAD23C6FB, 0x33620222,
    ])
}

@Test func twoHundredThousandStepsOnTwoFoodsLeaveThePagesState() {
    // "two foods: a fuzz of typing, leaving, Keep, clearing, the budget and the slider never breaks the answer"
    var r = Seeded(41)
    var rules = Rules("twoFoods")
    let kcals: [Double] = [0, 0.4, 3, 52, 207, 540, 588, 884, 3000]
    let budgets = ["0", "0.5", "1", "7.5", "100", "250.5", "740", "2000", "19999.5", "30000", "", "abc"]
    let texts = ["0", "1", "37.9", "120", "500", "5000", "1e6", "", "-5", "abc", "  "]
    var lines: [String] = []
    lines.reserveCapacity(200000)
    var thumb = 500.0
    for _ in 0..<20000 {
        let k0 = kcals[r.below(9)]
        let k1 = kcals[r.below(9)]
        let w0 = r.next() * 100
        let w1 = r.next() < 0.2 ? 0 : r.next() * 100
        var found = twoFound([k0, k1], [w0, w1])
        var budget = budgets[r.below(10)]
        for _ in 0..<10 {
            let op = r.below(7)
            let i = r.below(2)
            switch op {
            case 0, 1: found.type(i, r.pick(texts), kcalToUse: budget)
            case 2: found.leave(kcalToUse: budget)
            case 3: found.keep(i, kcalToUse: budget)
            case 4: found.type(i, "", kcalToUse: budget)
            case 5: budget = r.pick(budgets)
            default: found.slide(to: Double(r.below(1001)))
            }
            let a = found.answer(kcalToUse: budget)
            if let a {
                let whole = Numbers.num(budget).rounded(.down)
                rules.check(broken(a, whole) == nil, broken(a, whole) ?? "")
                rules.check(a.calories <= Swift.min(Numbers.num(budget), 20000).rounded(.down), "\(a.calories) over \(budget)")
                for v in [a.unused, a.proteinG, a.carbsG, a.fatG] + a.exact { rules.check(v.isFinite && v >= 0, "\(v)") }
                rules.check(found.answer(kcalToUse: budget) == a, "asking again changed the answer")
            }
            thumb = found.sliderAt(kcalToUse: budget, current: thumb)
            rules.check(thumb.isFinite && thumb >= 0 && thumb <= 1000, "thumb \(thumb)")
            lines.append("\(state(found)) \(line(a)) \(s(thumb))")
        }
    }
    #expect(lines.count == 200000) // 20,000 sequences of 10 steps
    #expect(lines.filter { $0.contains("null") }.count == 2680)
    expectDigests("twoFoods", lines, blockSize: 10000, [
        0xD663502F, 0x56063985, 0x545AA0F7, 0xC07F4DCA, 0xB84F8A6E, 0x0588473B, 0xDD0FA1DE, 0x6BCC85EC, 0xAA4AE19E, 0xDDA0C38C,
        0xD8550452, 0x559CB57B, 0xF5CAA0BE, 0xFD865020, 0x3DBDD41E, 0x75994866, 0x5AB0FFE5, 0x44FCA629, 0xF8AD7186, 0xD7C94C20,
    ])
}

// ---- not in the JavaScript tests

@Test func oddInputsGiveThePagesAnswers() {
    // Zeros of both signs, NaN, infinities, the smallest and largest Doubles, fewer weights than foods,
    // pins out of range and twice.
    let perGrams: [Double] = [0, -0.0, 0.004, 0.52, 1, 2, 5.4, 8.84, 9, .nan, .infinity, -1, 1e-300, 1e300, .leastNonzeroMagnitude]
    let macros: [Double] = [0, 3.5, 25, 99.9, 100, -5, 1e6, .nan]
    let weights: [Double] = [0, -0.0, 1, 0.3, 60, 1000, -5, .nan, .infinity, 1e300, 1e-300]
    let kcalTexts = ["", "abc", "0", "-0", "-5", "0.4", "1", "1.9", "201", "404", "740", "1000", "150.5", "19999.5", "20000", "20000.5", "30000",
                     "1e3", "0x1F4", " 500 ", "Infinity", "1e400", "5e-324", "1e-7"]
    let grams: [Double] = [0, -0.0, 0.5, 1, 37.9, 100, 450, 5000, 20000, 20001, 1e6, -5, .nan, .infinity, 1e300]
    var r = Seeded(2027)
    var lines: [String] = []
    for _ in 0..<20000 {
        let n = 1 + r.below(4)
        var foods: [UseUp.SplitFood] = []
        for _ in 0..<n { foods.append(UseUp.SplitFood(perGram: r.pick(perGrams), protein: r.pick(macros), carbs: r.pick(macros), fat: r.pick(macros))) }
        let count = r.next() < 0.1 ? r.below(n) : n
        var w: [Double] = []
        for _ in 0..<count { w.append(r.pick(weights)) }
        let kcal = r.pick(kcalTexts)
        var pins: [UseUp.Pin] = []
        for _ in 0..<r.below(4) { pins.append(UseUp.Pin(index: r.below(n + 2) - 1, grams: r.pick(grams), typing: r.next() < 0.3)) }
        lines.append(line(UseUp.split(foods, weights: w, kcalToUse: kcal, pins: pins)))
    }
    #expect(lines.filter { $0.contains("null") }.count == 2376)
    expectDigests("odd", lines, blockSize: 1000, [
        0x1B205F06, 0xF7DB7E76, 0x0089A8B8, 0x2C11395D, 0xB5E87295, 0x6E440F66, 0xD32F69CE, 0xAF42043F, 0x9A7742F5, 0xC756F6E1,
        0xC809DCB3, 0x9A93CC16, 0x39CBD57D, 0x61590CA3, 0xB34902F2, 0x10451DBC, 0x9367EBAC, 0xCD5D7AB9, 0xD0D6AAC8, 0x4CCDDA33,
    ])
}

/// The texts go to `UseUp.Several`, which reads each through `Numbers.withPoint` before the page's
/// functions: "12,5" is 12.5 g here, as the script's walks read it too.
@Test func walksOverTwoToFourFoodsLeaveThePagesState() {
    let kcals100: [Double] = [0, 52, 100, 200, 400, 540, 588, 884]
    let texts = ["0", "1", "10", "37.9", "50", "100", "450", "5000", "1e6", "", "-5", "abc", "  ", "-0", "0x20", " 60 ", "12,5", "1e-7", "Infinity"]
    let budgets = ["0", "1", "100", "500", "1000", "1200", "2000", "19999.5", "30000", "", "abc", "-0", " 740 "]
    var r = Seeded(4343)
    var lines: [String] = []
    for _ in 0..<5000 {
        let n = 2 + r.below(3)
        var foods: [UseUp.Food] = []
        for _ in 0..<n {
            let kcal = r.pick(kcals100)
            let protein = (r.next() * 300).rounded(.down) / 10
            let carbs = (r.next() * 300).rounded(.down) / 10
            let fat = (r.next() * 300).rounded(.down) / 10
            foods.append(UseUp.Food(name: "", kcal: kcal, protein: protein, carbs: carbs, fat: fat))
        }
        var weights: [Double] = []
        for _ in 0..<n { weights.append(r.next() < 0.2 ? 0 : r.next()) }
        var found = UseUp.Several(title: "", foods: foods, weights: weights)
        var budget = r.pick(budgets)
        var thumb = 500.0
        for _ in 0..<12 {
            let op = r.below(8)
            let i = r.below(n)
            switch op {
            case 0, 1: found.type(i, r.pick(texts), kcalToUse: budget)
            case 2: found.leave(kcalToUse: budget)
            case 3, 4: found.keep(i, kcalToUse: budget)
            case 5: found.type(i, "", kcalToUse: budget)
            case 6: budget = r.pick(budgets)
            default:
                if n == 2 { found.slide(to: Double(r.below(1001))) } else { found.leave(kcalToUse: budget) }
            }
            thumb = n == 2 ? found.sliderAt(kcalToUse: budget, current: thumb) : -1
            lines.append("\(state(found)) \(line(found.answer(kcalToUse: budget))) \(s(thumb))")
        }
    }
    #expect(lines.filter { $0.contains("null") }.count == 383)
    expectDigests("several", lines, blockSize: 5000, [
        0x5B7AEDF2, 0xABF5C901, 0x9AD56F6E, 0x097A759B, 0xA92C080B, 0x4BCAF590, 0xC429DDC6, 0xC350C56B, 0xA47693BB, 0x5C00FE23,
        0x0F1B82FD, 0x4E435302,
    ])
}
