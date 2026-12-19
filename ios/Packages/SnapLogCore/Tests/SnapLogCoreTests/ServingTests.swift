import Foundation
import SnapLogCore
import Testing

// The amount screen of a packaged food (issues #212, #213 and #215) and the checks on a product's
// numbers (#207). The first part is test/serving-size.test.js, test by test and row by row in its
// order, then test/label-no-barcode.test.js. After each `// ---- not in the JavaScript tests` line
// come rows those files lack, every expected value read from Node 22 running public/app.js's own
// functions, cut out of the page as test/serving-size.test.js cuts them. The last part runs seeded
// inputs through both and compares digests of every answer with the page's
// (Scripts/serving-digests.mjs makes the page's).

private typealias Reading = Serving.Reading
private typealias Amount = Serving.Amount

private func read(_ text: String) -> Reading? { Serving.readServingText(text) }

/// The JavaScript tests' `product(over)`: Cookies, 480 kcal, 5 g protein, 70 g carbs, 20 g fat per 100 g.
private func product(
    servingG: Double? = nil, servingText: String = "", unit: String = "g", kcal: Double = 480, protein: Double = 5,
    carbs: Double = 70, fat: Double = 20, name: String = "Cookies", guess: ServingGuess? = nil
) -> Product {
    Product(
        barcode: nil, name: name, kcal100g: kcal, protein100g: protein, carbs100g: carbs, fat100g: fat, servingG: servingG,
        servingText: servingText, unit: unit, source: "", servingGuess: guess
    )
}

private func reading(_ grams: Double, _ unit: String, _ count: Double?, _ name: String?) -> Reading {
    Reading(grams: grams, unit: unit, count: count, name: name)
}

/// `/^[a-z]{2,14}(?: [a-z]{2,14})?$/`, for the name checks.
private func isShortName(_ name: String) -> Bool {
    let words = name.split(separator: " ", omittingEmptySubsequences: false)
    return (1...2).contains(words.count)
        && words.allSatisfy { (2...14).contains($0.count) && $0.unicodeScalars.allSatisfy { $0.value >= 0x61 && $0.value <= 0x7A } }
}

// MARK: - test/serving-size.test.js

/// `REAL`: [serving_size as Open Food Facts printed it, its serving_quantity (nil when absent), what is read].
private let realCases: [(text: String, quantity: Double?, want: Reading?)] = [
    ("3g", 3, reading(3, "g", nil, nil)),
    ("1 serving (33 g)", 33, reading(33, "g", 1, nil)),
    ("1 can (354.9 mL)", 354.9, reading(354.9, "ml", 1, "can")),
    ("1 portion (28.3 g)", 28.3, reading(28.3, "g", 1, nil)),
    ("150.0g", 150, reading(150, "g", nil, nil)),
    ("20g", 20, reading(20, "g", nil, nil)),
    ("1 biscuit (10 g)", 10, reading(10, "g", 1, "biscuit")),
    ("23g", 23, reading(23, "g", nil, nil)),
    ("1 portion (13.8 g)", 13.8, reading(13.8, "g", 1, nil)),
    ("10 g (1 tranche)", 10, reading(10, "g", 1, "tranche")),
    ("100 g", 100, reading(100, "g", nil, nil)),
    ("30 g", 30, reading(30, "g", nil, nil)),
    ("1 oatcake (12.5 g)", 12.5, reading(12.5, "g", 1, "oatcake")),
    ("37.5 g (1 tranche (environ 37.5 g))", 37.5, nil),
    ("1 slice (48 g)", 48, reading(48, "g", 1, "slice")),
    ("40 g", 40, reading(40, "g", nil, nil)),
    ("", nil, nil),
]

/// "the shapes a label or USDA's household text takes".
private let shapeCases: [(text: String, want: Reading?)] = [
    ("3 cookies (34 g)", reading(34, "g", 3, "cookies")),
    ("3 COOKIES (34 g)", reading(34, "g", 3, "cookies")),
    ("34 g (3 cookies)", reading(34, "g", 3, "cookies")),
    ("2 tbsp (32g)", reading(32, "g", 2, "tbsp")),
    ("2 Tbsp (30 mL)", reading(30, "ml", 2, "tbsp")),
    ("1 bar 40 g", reading(40, "g", 1, "bar")),
    ("1 cup (240 ml)", reading(240, "ml", 1, "cup")),
    ("1/2 cup (120 g)", reading(120, "g", 0.5, "cup")),
    ("1 1/2 cups (360 g)", reading(360, "g", 1.5, "cups")),
    ("½ cup (120 g)", reading(120, "g", 0.5, "cup")),
    ("about 15 crackers (30 g)", reading(30, "g", 15, "crackers")),
    ("1 oz (28 g)", reading(28, "g", 1, nil)),
    ("8 fl oz (240 ml)", reading(240, "ml", 8, nil)),
    ("30 g (1 oz)", reading(30, "g", 1, nil)),
    ("2 slices (56 g)", reading(56, "g", 2, "slices")),
    ("1 pouch (28 grams)", reading(28, "g", 1, "pouch")),
    ("1 pizza (350 g)", reading(350, "g", 1, "pizza")),
    ("1 Stick (3g)", reading(3, "g", 1, "stick")),
    ("2 g", reading(2, "g", nil, nil)),
    ("1.5 g", nil),
    ("150.5 g", reading(150.5, "g", nil, nil)),
    ("1.25 g", nil),
    ("1 serving 30g", reading(30, "g", 1, nil)),
    // ---- not in the JavaScript tests
    ("1 \u{212A}iwi (30 g)", reading(30, "g", 1, "kiwi")), // the Kelvin sign lowercases to an ASCII k, in both
    ("30 G", reading(30, "g", nil, nil)),
    ("3 COOKIES (34 GRAMS)", reading(34, "g", 3, "cookies")),
    ("\u{A0}30 g\u{A0}", reading(30, "g", nil, nil)),
    ("30 g\u{A}", reading(30, "g", nil, nil)),
    ("30\u{A0}g", nil),
    ("30\u{9}g", nil),
    ("1 \u{130}ce (30 g)", nil),
    ("30 g\u{301}", nil),
    ("2 tbsp (32 g) (hello)", reading(32, "g", 2, "tbsp")), // a group after the weight is passed over when a count is before it
    ("2 cookie servings (60 g)", reading(60, "g", 2, nil)), // only a name that starts "serv" is held to a count of 1
    ("1 servings (30 g)", reading(30, "g", 1, nil)),
    ("1 serv (30 g)", reading(30, "g", 1, nil)),
    ("2 serv (30 g)", nil),
    ("2 fl oz (60 ml)", reading(60, "ml", 2, nil)),
    ("approx. 3 cookies (34 g)", reading(34, "g", 3, "cookies")),
    ("approx 3 cookies (34 g)", reading(34, "g", 3, "cookies")),
    ("approximately 3 cookies (34 g)", reading(34, "g", 3, "cookies")),
    ("approx.3 cookies (34 g)", nil),
    ("about  3 cookies (34 g)", reading(34, "g", 3, "cookies")),
    ("34 g (about 3 cookies)", reading(34, "g", 3, "cookies")),
    ("34 g (about)", nil),
    ("34 g ()", reading(34, "g", nil, nil)),
    ("3 cookies(34g)", reading(34, "g", 3, "cookies")),
    ("3 cookies ( 34 g )", reading(34, "g", 3, "cookies")),
    ("34g(3 cookies)", reading(34, "g", 3, "cookies")),
    ("34 g ( 3 cookies )", reading(34, "g", 3, "cookies")),
    ("(34 g) 3 cookies", nil),
    ("34 g 3 cookies", nil),
    ("\u{2153} cup (80 g)", reading(80, "g", 0.3333333333333333, "cup")),
    ("1 2/3 cups (100 g)", reading(100, "g", 1.6666666666666665, "cups")),
    ("10/3 cups (100 g)", reading(100, "g", 3.3333333333333335, "cups")),
    ("1/0 cup (30 g)", nil),
    ("\u{BD}\u{BD} cup (30 g)", nil),
    ("1\u{BD} cup (30 g)", nil),
    ("1 \u{BD} cup (30 g)", nil),
    ("1/2 (30 g)", reading(30, "g", 0.5, nil)),
    ("1 (30 g)", reading(30, "g", 1, nil)),
    ("\u{BD} (30 g)", reading(30, "g", 0.5, nil)),
    ("0.125 (30 g)", reading(30, "g", nil, nil)),
    ("007 cookies (30 g)", reading(30, "g", 7, "cookies")),
    ("200 cookies (300 g)", reading(300, "g", 200, "cookies")),
    ("201 cookies (300 g)", nil),
    ("1.95 g", reading(2, "g", nil, nil)), // rounded to a tenth before the floor of 2 g
    ("2.05 g", reading(2.1, "g", nil, nil)),
    ("5000.04 g", reading(5000, "g", nil, nil)), // rounded to a tenth before the ceiling
    ("5000.05 g", nil),
    ("025 g", reading(25, "g", nil, nil)),
    ("0030.0 g", reading(30, "g", nil, nil)),
    ("30.00 g", reading(30, "g", nil, nil)),
    ("1000.000 g", reading(1000, "g", nil, nil)),
    ("12.340 g", reading(12.3, "g", nil, nil)),
    ("99999.000 g", nil),
    ("1e3 g", nil),
    ("30 gram", reading(30, "g", nil, nil)),
    ("30 gramm", nil),
    ("30 gms", nil),
    ("30 millilitres", reading(30, "ml", nil, nil)),
    ("30 mls", nil),
    ("30.5.5 g", nil),
    ("30. g", nil),
    (".5 g", nil),
    ("1 can (12 fl oz) 355 ml", nil),
    ("2 a b (30 g)", nil),
    ("2 cookies' (30 g)", nil),
    ("3 cup-cakes (30 g)", nil),
    ("3 - cookies (30 g)", nil),
    ("1 big box (30 g)", nil),
    ("\u{BD}" + String(repeating: " ", count: 108) + "cup (120 g)", reading(120, "g", 0.5, "cup")), // 120 UTF-16 units
    ("\u{BD}" + String(repeating: " ", count: 109) + "cup (120 g)", nil), // 121
]

/// "anything with two readings is null, never a guess".
private let nullTexts: [String] = [
    "", "   ", "about", "about a handful", "1 cup", "2 tbsp", "1 oz", "4 oz (113 g", "4 oz 113 g)",
    "2 oz", "1 lb", "1 kg", "8 fl oz", "1.5 l",
    "30 g (35 ml)", "1 cup (240 g) (250 ml)", "2 tbsp (30 mL) (32 g)", "30g / 35g",
    "1-2 cookies (30 g)", "1 to 2 cookies (30 g)", "30-35 g", "30 – 40 g", "1 or 2 cookies (30 g)",
    "2 cookies (30 g each)", "2 cookies (15 g each) 30 g", "2 x 15 g", "2 x 15g",
    "2 servings (60 g)", "3 servings (90 g)", "0 cookies (30 g)", "0 g", "-30 g", "5001 g", "9999999 g",
    "1 cookie and 1 cracker (40 g)", "1 cookie, 30 g", "1 cookie + 1 cracker 30 g", "1 cookie; 30 g",
    "serving size: 30 g", "30 g dry", "30 g (1 oz) dry", "30 g (see back)",
    "1.000 g", "1.500 g", "0.125 g", "1,000 g", "2.000 g", "1 cup (1.000 g)",
    "1 g", "0.4 g", "1.9 g", "0.1 g", "1 stick (1 g)",
    "1 package (454 g)", "1 box (300 g)", "net wt 454 g", "total 454 g", "2 servings per container (454 g)",
    "1,5 cups (360 g)", "1.2.3 g", "30 g g", "g30", "30gg", "30 gm2", "30 gal",
    "3 cookies ((34 g))", "(((30 g)))", "((30 g)", "30 g)(",
    "<b>30 g</b>", "30 g <script>", "30\ng", "30 g\u{0}", "٣٠ g", "３０ g",
    "one cookie (30 g)", "a cookie (30 g)", "3x cookies (34 g)", "1 chocolate chip cookie bar (30 g)",
]

@Test func theRealOpenFoodFactsServingTextsGiveTheRightWeightOrNone() {
    for (text, quantity, want) in realCases {
        #expect(read(text) == want, "\(String(reflecting: text))")
        if let quantity, let want { #expect(want.grams == quantity, "\(text): the record's own quantity") }
    }
}

@Test func theShapesALabelOrUSDAsHouseholdTextTakes() {
    for (text, want) in shapeCases {
        #expect(read(text) == want, "\(String(reflecting: text))")
    }
}

@Test func anythingWithTwoReadingsIsNilNeverAGuess() {
    for text in nullTexts {
        #expect(read(text) == nil, "\(String(reflecting: text))")
    }
    // The page's `for (const bad of [null, undefined, 42, {}, [], true])`: a Swift String is always a string.
}

@Test func aNameFromTheRecordIsOnlyEverLettersAtMostTwoShortWords() {
    let hit = read("3 cookies (34 g)")
    #expect(hit?.name.map { !$0.isEmpty && $0.unicodeScalars.allSatisfy { $0.value >= 0x61 && $0.value <= 0x7A } } == true)
    let a = { (n: Int) in String(repeating: "a", count: n) }
    let b = { (n: Int) in String(repeating: "b", count: n) }
    for text in [
        "2 <img src=x onerror=1> (30 g)", "2 cookies's (30 g)", "2 a-b (30 g)", "2 cookies cookies cookies (30 g)",
        "2 \(a(15)) (30 g)", "2 \(a(14)) \(b(14)) (30 g)x",
    ] {
        if let r = read(text) { #expect(r.name == nil || isShortName(r.name ?? ""), "\(text)") }
    }
    #expect(read("2 \(a(15)) (30 g)") == nil)
    #expect(read("2 \(a(14)) \(b(9)) (30 g)")?.name == "\(a(14)) \(b(9))")
    #expect(read("2 \(a(14)) \(b(10)) (30 g)") == nil, "past 24 characters")
}

@Test func hostileTextOf120CharactersIsReadFastAndGivesAWeightOrNothing() {
    let r = { (s: String, n: Int) in String(repeating: s, count: n) }
    let nasty = [
        r("1", 120), r("1.", 60), r(" ", 60) + "30 g" + r(" ", 57), r("(", 120), r("1 ", 60),
        r("1/", 60), "30" + r(" ", 110) + "g", r("a ", 59) + "30 g", r("1 1/2 ", 20) + "30 g", r("0", 100) + "30 g",
        r("30 g ", 24), r("3", 60) + "." + r("3", 59) + " g", r("g", 120), r("1g", 60), r("1 g ", 30),
        r("( ", 60), r(") ", 60), r("½", 120), r("1 ", 30) + "cookies (30 g)", r("x", 120),
        r("about ", 20) + "30 g", "1" + r("0", 115) + " g", r("1 ", 20) + r("a", 60) + " (30 g)",
    ]
    let clock = ContinuousClock()
    let took = clock.measure {
        for _ in 0..<300 {
            for text in nasty {
                // `text.slice(0, 120)`: the first 120 UTF-16 units.
                let cut = String(decoding: Array(text.utf16.prefix(120)), as: UTF16.self)
                let got = read(cut)
                #expect(got == nil || (got!.grams > 0 && got!.grams <= 5000))
            }
        }
    }
    #expect(took < .seconds(2), "\(nasty.count * 300) hostile reads took \(took)")
}

@Test func textOfAnyLengthOver120IsNotRead() {
    #expect(read(String(repeating: "x", count: 121) + " 30 g") == nil)
    #expect(read("30 g " + String(repeating: "1", count: 120)) == nil)
    #expect(read("30 g" + String(repeating: " ", count: 10)) != nil)
}

/// The JavaScript tests' generator: `seed = (seed * 1664525 + 1013904223) % 2^32`, then `seed / 2^32`.
private struct Seeded {
    var seed: UInt64
    init(_ seed: UInt64) { self.seed = seed }
    mutating func next() -> Double {
        seed = (seed * 1664525 + 1013904223) % 4294967296
        return Double(seed) / 4294967296
    }
    /// `list[Math.floor(rnd() * list.length)]`.
    mutating func pick<T>(_ list: [T]) -> T { list[Int((next() * Double(list.count)).rounded(.down))] }
}

@Test func aFuzzOfRandomPrintableTextNeverGivesAWeightThatIsNotInTheText() throws {
    let alphabet = Array("0123456789 .()/-gmlGMLoz tbspcupcookiesabout,x½".unicodeScalars)
    #expect(alphabet.count == 47)
    // The test's own pattern, with [0-9] for JavaScript's ASCII \d.
    let weight = try NSRegularExpression(
        pattern: #"(?<![0-9.a-z])([0-9]+(?:\.[0-9]+)?)\s*(?:g|gr|gm|grams?|ml|milliliters?|millilitres?)(?![a-z])"#
    )
    var rnd = Seeded(12345)
    var hits = 0
    for _ in 0..<20000 {
        var text = String.UnicodeScalarView()
        let length = 1 + Int((rnd.next() * 30).rounded(.down))
        for _ in 0..<length { text.append(rnd.pick(alphabet)) }
        let t = String(text)
        guard let r = read(t) else { continue }
        hits += 1
        // Whatever it read, that number followed by g or ml is in the text, and it is the only weight.
        let lower = t.lowercased()
        let found = weight.matches(in: lower, range: NSRange(lower.startIndex..., in: lower))
        #expect(found.count == 1, "\(t)")
        if found.count == 1, let range = Range(found[0].range(at: 1), in: lower) {
            #expect(r.grams == Numbers.round1(JS.number(String(lower[range]))), "\(t)")
        }
    }
    #expect(hits > 0)
}

@Test func unitNamesTheOneAndTheManyFromWhatIsPrinted() {
    let cases: [(name: String, count: Double, one: String, many: String)] = [
        ("cookies", 3, "cookie", "cookies"), ("cookie", 1, "cookie", "cookies"), ("slices", 2, "slice", "slices"),
        ("pieces", 2, "piece", "pieces"), ("cup", 1, "cup", "cups"), ("cups", 1.5, "cup", "cups"), ("tbsp", 2, "tbsp", "tbsp"),
        ("berries", 10, "berry", "berries"), ("berry", 1, "berry", "berries"), ("glasses", 2, "glass", "glasses"),
        ("pie", 1, "pie", "pies"), ("potato chips", 14, "potato chip", "potato chips"), ("chips", 1, "chip", "chips"),
    ]
    for (name, count, one, many) in cases {
        #expect(Serving.servingUnitNames(name, count) == .init(one: one, many: many), "\(name)")
    }
}

@Test func aProductWithServingGIsNeverChangedByTheText() {
    let withG = Serving.productServing(product(servingG: 34, servingText: "3 cookies (34 g)"))
    #expect(withG?.grams == 34)
    #expect(withG?.derived == false)
    #expect(withG?.unit?.many == "cookies")
    // A text that disagrees, or says nothing, leaves the record's number alone and offers no unit.
    let plain34 = Serving.Size(grams: 34, derived: false, unit: nil)
    #expect(Serving.productServing(product(servingG: 34, servingText: "3 cookies (50 g)")) == plain34)
    #expect(Serving.productServing(product(servingG: 34, servingText: "")) == plain34)
    #expect(Serving.productServing(product(servingG: 34, servingText: "30 g")) == plain34)
    // A record's 33 against a text's 33 g, and the 2 percent the text may differ by.
    #expect(Serving.productServing(product(servingG: 33, servingText: "1 serving (33 g)")) != nil)
    #expect(Serving.productServing(product(servingG: 28.3, servingText: "10 chips (28 g)"))?.unit != nil)
    let ninety = Serving.productServing(product(servingG: 100, servingText: "3 cookies (90 g)"))
    #expect(ninety != nil && ninety?.unit == nil)
}

@Test func theThreeCasesAServingGAServingTextOnlyAndNeither() {
    let one = Amount(mode: .servings, amount: "1", exact: nil)
    #expect(Serving.productStart(product(servingG: 32, servingText: "2 tbsp (32 g)")) == one)
    let textOnly = product(servingText: "3 cookies (34 g)")
    #expect(Serving.productStart(textOnly) == one)
    #expect(Serving.productServing(textOnly)?.grams == 34)
    #expect(Serving.productServing(textOnly)?.derived == true)
    for none in [product(), product(servingText: "about a handful"), product(servingText: "2 oz")] {
        #expect(Serving.productStart(none) == Amount(mode: .grams, amount: "", exact: nil))
        #expect(Serving.productServing(none) == nil)
    }
}

@Test func theTextsUnitMustBeTheProductsOwnUnit() {
    #expect(Serving.productServing(product(servingText: "1 cup (240 ml)", unit: "g")) == nil)
    #expect(Serving.productServing(product(servingText: "30 g", unit: "ml")) == nil)
    #expect(Serving.productServing(product(servingText: "1 cup (240 ml)", unit: "ml"))?.grams == 240)
    // A record's own serving_g is never second-guessed by the text's unit.
    #expect(Serving.productServing(product(servingG: 240, servingText: "1 cup (240 ml)", unit: "g"))?.grams == 240)
}

@Test func twoCookiesOf3CookiesAre22Point7GWithTheCaloriesToMatch() {
    let p = product(servingText: "3 cookies (34 g)", kcal: 480)
    let sv = Serving.productServing(p)
    #expect(Numbers.round1(sv?.unit?.g ?? 0) == 11.3)
    let grams = Numbers.round1(2 * Serving.gramsPer(p, .unit))
    #expect(grams == 22.7)
    #expect(Numbers.round((480 * grams) / 100) == 109)
    #expect(Serving.productPortion(p, .unit, 2, grams) == "2 cookies (22.7 g)")
    #expect(Serving.productPortion(p, .unit, 1, 11.3) == "1 cookie (11.3 g)")
    #expect(Serving.productPortion(p, .unit, 0.5, 5.7) == "0.5 cookies (5.7 g)")
    #expect(Serving.productPortion(p, .servings, 1, 34) == "1 serving (34 g)")
    #expect(Serving.productPortion(p, .servings, 2.5, 85) == "2.5 servings (85 g)")
    #expect(Serving.productPortion(p, .grams, 0, 40) == "40 g")
    #expect(Serving.productPortion(p, .oz, 4, 113.4) == "4 oz (113.4 g)")
}

@Test func theUnitsConvertTheAmountShown() {
    let p = product(servingG: 34, servingText: "3 cookies (34 g)")
    #expect(Serving.gramsPer(p, .servings) == 34)
    #expect(Numbers.round2(Serving.gramsPer(p, .unit)) == 11.33)
    #expect(Serving.gramsPer(p, .grams) == 1)
    #expect(Serving.gramsPer(p, .oz) == 28.3495)
    // 2 servings is 68 g, 6 cookies, 2.4 oz.
    let g = 2 * Serving.gramsPer(p, .servings)
    #expect(Numbers.round1(g / Serving.gramsPer(p, .unit)) == 6)
    #expect(Numbers.round2(g / Serving.gramsPer(p, .oz)) == 2.4)
    // A drink is counted in fluid ounces.
    #expect(Serving.gramsPer(product(servingG: 355, unit: "ml"), .oz) == 29.5735)
    #expect(Serving.productPortion(product(servingG: 355, unit: "ml"), .oz, 12, 354.9) == "12 fl oz (354.9 ml)")
    // No serving known: servings and the label's unit are zero.
    #expect(Serving.gramsPer(product(), .servings) == 0)
    #expect(Serving.gramsPer(product(), .unit) == 0)
}

// "itemGrams reads the new portion shapes" is the log-again reader (`itemGrams`), which C1 ports with
// test/log-again.test.js; its rows from this file go there.

@Test func switchingTheUnitKeepsTheExactGrams() {
    let typed = { (mode: Serving.Mode, amount: String) in Amount(mode: mode, amount: amount, exact: nil) }
    // 100 g with a 34 g serving: 2.94 servings, not 2.9 (98.6 g).
    let p34 = product(servingG: 34, servingText: "3 cookies (34 g)")
    var s = typed(.grams, "100")
    s = Serving.switchUnit(p34, s, to: .servings)
    #expect(s.amount == "2.94")
    #expect(Serving.amountGrams(p34, s) == 100)
    #expect(
        Serving.productPortion(p34, .servings, Numbers.num(s.amount), Numbers.round1(Serving.amountGrams(p34, s))) == "2.94 servings (100 g)"
    )
    s = Serving.switchUnit(p34, s, to: .unit)
    #expect(Serving.amountGrams(p34, s) == 100)
    s = Serving.switchUnit(p34, s, to: .oz)
    #expect(Serving.amountGrams(p34, s) == 100)
    s = Serving.switchUnit(p34, s, to: .grams)
    #expect(s == Amount(mode: .grams, amount: "100", exact: 100))
    // 120 g with a 500 g serving: 0.24 servings, not 0.2 (100 g).
    let p500 = product(servingG: 500)
    s = Serving.switchUnit(p500, typed(.grams, "120"), to: .servings)
    #expect(s.amount == "0.24")
    #expect(Serving.amountGrams(p500, s) == 120)
    #expect(Serving.switchUnit(p500, s, to: .grams).amount == "120")
    // A serving of 5000 g needs three digits.
    #expect(Serving.amountText(120, 5000) == "0.024")
    // Typing takes a new exact amount.
    s.amount = "0.5"
    s.exact = nil
    #expect(Serving.amountGrams(p500, s) == 250)
    // Ounces and back: 2 oz is 56.7 g, and 2 oz again.
    let o = Serving.switchUnit(p34, typed(.oz, "2"), to: .grams)
    #expect(o.amount == "56.7")
    #expect(Serving.switchUnit(p34, o, to: .oz).amount == "2")
    // An empty field stays empty. (A unit the page does not know cannot be a Serving.Mode.)
    #expect(Serving.switchUnit(p34, typed(.grams, ""), to: .servings) == Amount(mode: .servings, amount: "", exact: nil))
}

@Test func theAmountShownTimesTheUnitsWeightIsTheGramsShown() {
    var rnd = Seeded(7)
    for _ in 0..<5000 {
        let per = Numbers.round1(2 + rnd.next() * 600)
        let grams = Numbers.round1(1 + rnd.next() * 1500)
        let shown = JS.number(Serving.amountText(grams, per))
        #expect(abs(shown * per - grams) < 0.05 + 1e-9, "\(grams) g in \(per) g: shows \(shown)")
        #expect(Numbers.round1(grams) == grams)
    }
}

@Test func aServingOf4To13GramsThreeRoundTripsComeBackToTheGrams() {
    for per in [4.0, 6, 7, 9, 13] {
        let p = product(servingG: per)
        for grams in [100.0, 120, 33, 250.5] {
            var s = Amount(mode: .grams, amount: JS.string(grams), exact: nil)
            for _ in 0..<3 {
                s = Serving.switchUnit(p, s, to: .servings)
                s = Serving.switchUnit(p, s, to: .oz)
                s = Serving.switchUnit(p, s, to: .grams)
            }
            #expect(Numbers.round1(Serving.amountGrams(p, s)) == grams)
            #expect(s.amount == JS.string(grams))
        }
    }
}

// ---------- issue #215 ----------

@Test func unitNamesAPluralThatCannotBeFormedSafelyIsShownAsPrinted() {
    let names = Serving.servingUnitNames
    #expect(names("cup dry", 1) == .init(one: "cup dry", many: "cup dry"))
    #expect(names("cup prepared", 1) == .init(one: "cup prepared", many: "cup prepared"))
    #expect(names("cups dry", 2) == nil)
    #expect(names("cookies", 1) == .init(one: "cookie", many: "cookies"))
    #expect(names("loaf", 1) == .init(one: "loaf", many: "loaf"))
    #expect(names("potato", 1) == .init(one: "potato", many: "potato"))
    #expect(names("fish", 1) == .init(one: "fish", many: "fish"))
    #expect(names("potatoes", 3) == nil)
    #expect(names("loaves", 3) == nil)
    #expect(names("candy", 1) == .init(one: "candy", many: "candies"))
    #expect(names("glass", 1) == .init(one: "glass", many: "glasses"))
    #expect(names("monkeys", 2) == .init(one: "monkey", many: "monkeys"))
    let cookies = product(servingG: 11, servingText: "1 cookies (11 g)")
    #expect(Serving.productPortion(cookies, .unit, 1, 11) == "1 cookie (11 g)")
    #expect(Serving.productPortion(cookies, .unit, 2, 22) == "2 cookies (22 g)")
    let dry = product(servingG: 40, servingText: "1 cup dry (40 g)")
    #expect(Serving.unitChoices(dry)[1].label == "Cup dry")
    #expect(Serving.productPortion(dry, .unit, 1, 40) == "1 cup dry (40 g)")
}

@Test func aHouseholdTextWithACountAndANameButNoWeightUsesTheRecordsServingG() {
    #expect(Serving.readCountText("3 cookies") == .init(count: 3, name: "cookies"))
    #expect(Serving.readCountText("about 15 crackers") == .init(count: 15, name: "crackers"))
    #expect(Serving.readCountText("1/2 cup") == .init(count: 0.5, name: "cup"))
    let sv = Serving.productServing(product(servingG: 34, servingText: "3 cookies"))
    #expect(sv?.grams == 34)
    #expect(sv?.derived == false)
    #expect(sv?.unit?.many == "cookies")
    #expect(Numbers.round1(sv?.unit?.g ?? 0) == 11.3)
    #expect(Serving.productServing(product(servingG: 240, servingText: "1 cup"))?.unit?.one == "cup")
    #expect(Serving.productServing(product(servingText: "3 cookies")) == nil)
    let nulls = [
        "", "cookies", "3", "1 serving", "2 servings", "1 box", "1 package", "1 oz", "8 fl oz", "about", "3 cookies each", "3 or 4 cookies",
        "3-4 cookies", "3 cookies and 2 bars", "3x cookies", "one cookie", "3 cookies, 2 bars", "0 cookies",
        "250 cookies", "3 chocolate chip cookies", "<b>3 cookies</b>",
    ]
    for text in nulls {
        #expect(Serving.readCountText(text) == nil, "\(String(reflecting: text))")
        #expect(Serving.productServing(product(servingG: 34, servingText: text))?.unit == nil, "\(text)")
    }
    #expect(Serving.readCountText("3 cookies (34 g)") == nil)
    #expect(Numbers.round1(Serving.productServing(product(servingG: 355, servingText: "1 can", unit: "ml"))?.unit?.g ?? 0) == 355)
}

@Test func aCountOrWeightWithThreeDecimalsKeepsTheWeightWhenItIsUnambiguous() {
    #expect(read("0.125 cup (30 g)") == reading(30, "g", nil, nil))
    #expect(read("3.500 cookies (34 g)") == reading(34, "g", nil, nil))
    #expect(read("34 g (0.125 cup)") == reading(34, "g", nil, nil))
    #expect(Serving.productServing(product(servingText: "0.125 cup (30 g)"))?.unit == nil)
    #expect(read("0.125 box (30 g)") == nil)
    #expect(read("0.125 servings (30 g)") == nil)
    #expect(read("3 cookies (34.500 g)") == reading(34.5, "g", 3, "cookies"))
    #expect(read("30.000 g") == reading(30, "g", nil, nil))
    #expect(read("125.250 g") == reading(125.3, "g", nil, nil))
    for text in ["1.000 g", "1.500 g", "2.000 g", "5.000 g", "9.250 g", "34.123 g", "34.5000 g", "0.125 g", "one cup (30 g)", "3x cookies (34 g)"] {
        #expect(read(text) == nil, "\(text)")
    }
}

@Test func theClosedUnitListHoldsOnlyAShortWordAndTheWeightOfAUnitIsALineOfText() {
    let p = product(servingG: 28, servingText: "28 g")
    #expect(Serving.unitChoices(p).map { [$0.value.rawValue, $0.label] } == [["servings", "Servings"], ["grams", "Grams"], ["oz", "Ounces"]])
    #expect(Serving.unitNote(p, .servings) == "1 serving is 28 g")
    #expect(Serving.unitNote(p, .grams) == "")
    #expect(Serving.unitNote(p, .oz) == "1 oz is 28.3 g")
    let cookies = product(servingG: 34, servingText: "3 cookies (34 g)")
    #expect(Serving.unitChoices(cookies).map(\.label) == ["Servings", "Cookies", "Grams", "Ounces"])
    #expect(Serving.unitNote(cookies, .unit) == "1 cookie is 11.3 g")
    #expect(Serving.unitNote(cookies, .servings) == "1 serving is 34 g")
    let drink = product(servingG: 355, servingText: "1 can (355 ml)", unit: "ml")
    #expect(Serving.unitChoices(drink).map(\.label) == ["Servings", "Cans", "Millilitres", "Fluid ounces"])
    #expect(Serving.unitNote(drink, .oz) == "1 fl oz is 29.6 ml")
    #expect(Serving.unitNote(drink, .unit) == "1 can is 355 ml")
    #expect(Serving.unitChoices(product()).map(\.label) == ["Grams", "Ounces"])
    #expect(Serving.unitNote(product(), .grams) == "")
    // The longest name the reader allows (24 characters) is cut for the list; the line says it whole.
    let longName = String(repeating: "a", count: 14) + " " + String(repeating: "b", count: 8) + "s"
    let long = product(servingG: 34, servingText: "3 \(longName) (34 g)")
    #expect(longName.utf16.count == 24)
    let labels = Serving.unitChoices(long).map(\.label)
    #expect(labels.allSatisfy { $0.utf16.count <= 16 }, "\(labels)")
    #expect(labels[1].hasSuffix("…"))
    #expect(Serving.unitNote(long, .unit).hasPrefix("1 \(longName.prefix(20))"), "\(Serving.unitNote(long, .unit))")
}

@Test func aServingChangedWhileAnAmountIsEntered() {
    let before = product(servingG: 34, servingText: "3 cookies (34 g)")
    let after = product(servingG: 40, servingText: "3 cookies (40 g)")
    // Typed 100 g, shown as 2.94 servings after a unit switch: the grams were meant.
    let shown = Serving.switchUnit(before, Amount(mode: .grams, amount: "100", exact: nil), to: .servings)
    var r = Serving.afterServingChange(before: before, product: after, shown)
    #expect(r.mode == .servings)
    #expect(Serving.amountGrams(after, r) == 100)
    #expect(r.amount == "2.5")
    #expect(r.note == "")
    // Typed 2 servings: 2 servings stays, 80 g now, and the screen says so.
    r = Serving.afterServingChange(before: before, product: after, Amount(mode: .servings, amount: "2", exact: nil))
    #expect(r.amount == "2")
    #expect(Serving.amountGrams(after, r) == 80)
    #expect(r.note == "The serving is now 40 g, so 2 servings is 80 g.")
    // The same with the label's unit: 3 cookies of 13.3 g.
    r = Serving.afterServingChange(before: before, product: after, Amount(mode: .unit, amount: "3", exact: nil))
    #expect(r.mode == .unit)
    #expect(r.note == "The cookie is now 13.3 g, so 3 cookies is 40 g.")
    // Typed grams and ounces never move.
    #expect(
        Serving.afterServingChange(before: before, product: after, Amount(mode: .grams, amount: "75", exact: nil))
            == Amount(mode: .grams, amount: "75", exact: nil, note: "")
    )
    #expect(Serving.afterServingChange(before: before, product: after, Amount(mode: .oz, amount: "2", exact: nil)).amount == "2")
    // The serving taken away: servings that were typed become the grams they were.
    r = Serving.afterServingChange(before: before, product: product(), Amount(mode: .servings, amount: "2", exact: nil))
    #expect(r.mode == .grams)
    #expect(Serving.amountGrams(product(), r) == 68)
    // The label's unit gone but the serving stays: the same grams, in servings.
    let noUnit = product(servingG: 34, servingText: "")
    r = Serving.afterServingChange(before: before, product: noUnit, Amount(mode: .unit, amount: "3", exact: nil))
    #expect(r.mode == .servings)
    #expect(Serving.amountGrams(noUnit, r) == 34)
    // Nothing typed yet: the start of a new scan.
    #expect(Serving.afterServingChange(before: product(), product: after, Amount(mode: .grams, amount: "", exact: nil)) == Serving.productStart(after))
    // Grams typed, then a serving given: the grams stay.
    r = Serving.afterServingChange(before: product(), product: after, Amount(mode: .grams, amount: "100", exact: nil))
    #expect([r.mode.rawValue, r.amount] == ["grams", "100"])
}

@Test func typingAnAmountTakesTheExplanationLineAwayAndTheTypedNumberIsTheAmount() {
    let before = product(servingG: 34)
    let after = product(servingG: 40)
    var s = Serving.afterServingChange(before: before, product: after, Amount(mode: .servings, amount: "2", exact: nil))
    #expect(s.note.hasPrefix("The serving is now 40 g"))
    s = Serving.typeAmount(s, "5")
    #expect(s.amount == "5" && s.exact == nil && s.note == "")
    // (The page also takes the line off the screen there, so the keyboard stays up: the app's part.)
    #expect(Serving.amountGrams(after, s) == 200)
    #expect(Serving.typeAmount(Amount(mode: .grams, amount: ""), "7") == Amount(mode: .grams, amount: "7", exact: nil, note: ""))
}

@Test func aMeasureIsNeverACountedUnitInAnySingularPluralOrShortForm() {
    let measures = [
        "oz", "ozs", "ounce", "ounces", "g", "gs", "gr", "grs", "gm", "gms", "gram", "grams", "mg", "mgs", "milligram", "milligrams", "mcg", "microgram",
        "ml", "mls", "milliliter", "milliliters", "millilitre", "millilitres", "floz", "dl", "cl", "l", "ltr", "ltrs", "liter", "liters", "litre", "litres",
        "pint", "pints", "pt", "quart", "quarts", "qt", "gallon", "gallons", "gal", "lb", "lbs", "pound", "pounds", "kg", "kgs", "kilo", "kilos", "kilogram", "kilograms",
    ]
    for m in measures {
        let text = "2 \(m)"
        #expect(Serving.readCountText(text) == nil, "\(text)")
        #expect(Serving.productServing(product(servingG: 30, servingText: text))?.unit == nil, "\(text)")
        if let weighted = read("2 \(m) (57 g)") { #expect(weighted.name == nil, "2 \(m) (57 g)") }
    }
    #expect(read("2 ozs (57 g)") == reading(57, "g", 2, nil))
    #expect(Serving.readCountText("2 tbsp") == .init(count: 2, name: "tbsp"))
    #expect(Serving.productServing(product(servingG: 30, servingText: "2 tsp"))?.unit?.g == 15)
    #expect(Serving.productServing(product(servingG: 30, servingText: "1 cup"))?.unit?.one == "cup")
}

@Test func unitNamesNeverShowAWordThatWasNotPrintedUnlessItIsAPlainRegularCase() {
    for (name, count) in [("men", 2.0), ("children", 2), ("mice", 2), ("man", 1), ("child", 1), ("mouse", 1), ("gas", 1), ("bar bar", 1), ("pizza", 1)] {
        #expect(Serving.servingUnitNames(name, count) == .init(one: name, many: name), "\(name)")
    }
    for (name, count) in [("series", 1.0), ("series", 2), ("species", 2), ("movies", 2), ("pieces cookies", 3), ("cups dry", 2)] {
        #expect(Serving.servingUnitNames(name, count) == nil, "\(name)")
    }
    let pairs: [(String, Double, String)] = [
        ("cookies", 3, "cookie"), ("slices", 2, "slice"), ("pieces", 4, "piece"), ("chips", 14, "chip"), ("glasses", 2, "glass"),
        ("berries", 10, "berry"), ("boxes", 2, "box"), ("fries", 12, "fry"), ("crackers", 6, "cracker"), ("bars", 2, "bar"),
        ("potato chips", 14, "potato chip"),
    ]
    for (name, count, one) in pairs {
        #expect(Serving.servingUnitNames(name, count) == .init(one: one, many: name), "\(name)")
    }
    for (one, many) in [("cookie", "cookies"), ("cup", "cups"), ("glass", "glasses"), ("candy", "candies"), ("sandwich", "sandwiches"), ("pie", "pies")] {
        #expect(Serving.servingUnitNames(one, 1) == .init(one: one, many: many), "\(one)")
    }
    let sv = Serving.productServing(product(servingG: 30, servingText: "2 men"))
    #expect(sv?.unit?.g == 15)
    #expect(sv?.unit?.many == "men")
}

@Test func theLabelScreensBackGoesToTheProductItWasOpenedFrom() {
    #expect(Serving.labelBackView(openedFromProduct: true) == .product)
    #expect(Serving.labelBackView(openedFromProduct: false) == .from)
}

// MARK: - test/label-no-barcode.test.js

/// The route's own bounds (`ProductEdit` in server/barcode-routes.js): which bodies the page refuses. The
/// JavaScript test sends each to the real route and holds the page to the same answer.
private let labelCases: [(what: String, body: Product, refused: Bool)] = {
    let ok = Product(
        barcode: nil, name: "Chicken tray", brand: "", kcal100g: 144, protein100g: 10, carbs100g: 8, fat100g: 6, servingG: 374,
        servingText: "1 tray (374 g)", unit: "g", source: "label"
    )
    func with(_ change: (inout Product) -> Void) -> Product {
        var p = ok
        change(&p)
        return p
    }
    let r = { (s: String, n: Int) in String(repeating: s, count: n) }
    return [
        ("a good one", ok, false),
        ("a name of spaces", with { $0.name = "" }, true), // the page trims before it checks, as the form does
        ("a name of 120", with { $0.name = r("n", 120) }, false),
        ("a name of 121", with { $0.name = r("n", 121) }, true),
        ("a brand of 120", with { $0.brand = r("b", 120) }, false),
        ("a brand of 121", with { $0.brand = r("b", 121) }, true),
        ("a printed serving of 120", with { $0.servingText = r("s", 120) }, false),
        ("a printed serving of 121", with { $0.servingText = r("s", 121) }, true),
        ("a serving of 5000", with { $0.servingG = 5000 }, false),
        ("a serving over 5000", with { $0.servingG = 5000.1 }, true),
        ("a serving of 25000", with { $0.servingG = 25000 }, true),
        ("a serving of 0", with { $0.servingG = 0 }, true),
        ("no serving", with { $0.servingG = nil }, false),
        ("900 kcal", with { $0.kcal100g = 900 }, false),
        ("over 900 kcal", with { $0.kcal100g = 900.1 }, true),
        ("100 g of fat", with { $0.fat100g = 100 }, false),
        ("over 100 g of fat", with { $0.fat100g = 100.1 }, true),
        ("over 100 g of protein", with { $0.protein100g = 101 }, true),
        ("over 100 g of carbs", with { $0.carbs100g = 101 }, true),
        ("millilitres", with { $0.unit = "ml"; $0.servingG = 5000 }, false),
        ("millilitres over", with { $0.unit = "ml"; $0.servingG = 5001 }, true),
    ]
}()

@Test func thePageRefusesExactlyWhatTheServerRefusesForAProductsNumbers() {
    for (what, body, refused) in labelCases {
        var trimmed = body
        trimmed.name = JS.trim(body.name)
        let pageRefuses = !ProductInfo.productProblem(trimmed).isEmpty || !ProductInfo.per100Problem(trimmed).isEmpty
        #expect(pageRefuses == refused, "\(what): the page and the server disagree")
    }
    var unnamed = labelCases[0].body
    unnamed.name = ""
    #expect(ProductInfo.productProblem(unnamed) == "Name the product.")
}

// MARK: - test/analyze.test.js and test/off-products.test.js: the credit

private func creditText(_ parts: [ProductInfo.CreditPart]?) -> String? {
    parts?.map {
        switch $0 {
        case let .text(text): return text
        case let .link(_, text): return text
        }
    }.joined()
}

private func creditLinks(_ parts: [ProductInfo.CreditPart]?) -> [String] {
    (parts ?? []).compactMap {
        if case let .link(href, _) = $0 { return href }
        return nil
    }
}

@Test func anOpenFoodFactsProductIsCreditedWithItsLicenceNamedAndLinks() {
    let parts = ProductInfo.creditParts(source: "off", barcode: "00012345678905")
    #expect(creditText(parts) == "Contains information from Open Food Facts contributors, which is made available here under the Open Database License (ODbL).")
    #expect(creditLinks(parts) == ["https://world.openfoodfacts.org/product/00012345678905", "https://opendatacommons.org/licenses/odbl/1-0/"])
}

@Test func aUSDAProductListsFoodDataCentralAsItsSourceAndOtherSourcesCarryNoCredit() {
    let parts = ProductInfo.creditParts(source: "usda", barcode: "00012345678905")
    #expect(creditText(parts) == "Source: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central.")
    #expect(creditLinks(parts) == ["https://fdc.nal.usda.gov/"])
    for source in ["label", "edit", nil] {
        #expect(ProductInfo.creditParts(source: source, barcode: "00012345678905") == nil)
    }
}

@Test func aHostileBarcodeReachesTheAddressAsDigitsOnly() {
    // The page's `{}` cannot be a Swift String; nil is null and undefined.
    for bad in [#"1"><script>alert(1)</script>"#, "../../x?y=1#z", "javascript:alert(1)", "12 34\n56", nil] {
        // /^https:\/\/world\.openfoodfacts\.org\/(product\/\d+)?$/
        let href = creditLinks(ProductInfo.creditParts(source: "off", barcode: bad))[0]
        let rest = href.dropFirst("https://world.openfoodfacts.org/".count)
        let digits = rest.dropFirst("product/".count)
        #expect(href.hasPrefix("https://world.openfoodfacts.org/"))
        #expect(
            rest.isEmpty || (rest.hasPrefix("product/") && !digits.isEmpty && digits.allSatisfy { $0.isASCII && $0.isNumber }),
            "\(String(describing: bad))"
        )
    }
}

@Test func aCorrectionOfADatabasesProductKeepsThatDatabasesCredit() {
    func credit(_ source: String, _ origin: String?, _ mine: Bool) -> String? {
        let p = Product(
            barcode: "00051500255162", name: "", kcal100g: 0, protein100g: 0, carbs100g: 0, fat100g: 0, servingG: nil, servingText: "",
            unit: "g", source: source, origin: origin, mine: mine
        )
        return creditText(ProductInfo.creditParts(source: ProductInfo.creditSource(p), barcode: "00051500255162"))
    }
    #expect(credit("edit", "off", true)?.hasPrefix("Contains information from Open Food Facts contributors") == true)
    #expect(credit("edit", "usda", true)?.hasPrefix("Source: U.S. Department of Agriculture") == true)
    #expect(credit("off", "off", true)?.hasPrefix("Contains information from Open Food Facts") == true, "a kept answer")
    #expect(credit("off", nil, false)?.hasPrefix("Contains information from Open Food Facts") == true, "the shared product")
    for (source, mine) in [("edit", true), ("label", true), ("label", false)] {
        #expect(credit(source, nil, mine) == nil, "\(source) \(mine)")
    }
    #expect(ProductInfo.sourceText(source: "edit", origin: "off", mine: true) == "your own correction of Open Food Facts")
    #expect(ProductInfo.sourceText(source: "edit", origin: "usda", mine: true) == "your own correction of USDA FoodData Central")
    #expect(ProductInfo.sourceText(source: "edit", origin: nil, mine: true) == "your own correction")
}

// MARK: - Rows not in the JavaScript tests, each read from Node 22 running public/app.js

// ---- not in the JavaScript tests

/// `[text, readCountText(text)]`.
private let countTextCases: [(text: String, want: Serving.Counted?)] = [
    ("about\u{A0}3 cookies", .init(count: 3, name: "cookies")), // "about" and any white space go before the character check
    ("About 3 cookies", .init(count: 3, name: "cookies")),
    ("approx. 2 bars", .init(count: 2, name: "bars")),
    ("approximately 2 bars", .init(count: 2, name: "bars")),
    ("3 \u{212A}iwis", .init(count: 3, name: "kiwis")),
    ("1 cup\u{A0}", .init(count: 1, name: "cup")),
    ("1\u{A0}cup", nil),
    ("3  cookies", .init(count: 3, name: "cookies")),
    ("3 cookies  bars", nil),
    ("3cookies", .init(count: 3, name: "cookies")),
    ("\u{BD} cup", .init(count: 0.5, name: "cup")),
    ("\u{2154} cup", .init(count: 0.6666666666666666, name: "cup")),
    ("1 1/2 cups", .init(count: 1.5, name: "cups")),
    ("1.5 cups", .init(count: 1.5, name: "cups")),
    ("200 chips", .init(count: 200, name: "chips")),
    ("201 chips", nil),
    ("3 COOKIES", .init(count: 3, name: "cookies")),
    ("3 pieces.", nil),
    ("3 per", nil),
    ("3 x cookies", nil),
    ("3 cookies yield", nil),
    ("3 boxes", .init(count: 3, name: "boxes")),
    ("1/2cup", .init(count: 0.5, name: "cup")),
    ("3 cookie each", nil),
    ("1" + String(repeating: " ", count: 52) + "cookies", .init(count: 1, name: "cookies")), // 60 UTF-16 units
    ("1" + String(repeating: " ", count: 53) + "cookies", nil), // 61
]

/// `[name, count, servingUnitNames(name, count)]`.
private let unitNameCases: [(name: String, count: Double, want: Serving.UnitNames?)] = [
    ("dishes", 2, .init(one: "dish", many: "dishes")),
    ("classes", 2, .init(one: "class", many: "classes")),
    ("buses", 2, nil),
    ("gas", 2, .init(one: "gas", many: "gas")),
    ("bus", 1, .init(one: "bus", many: "bus")),
    ("tortillas", 2, .init(one: "tortillas", many: "tortillas")), // "as" is never read as a plural
    ("tortilla", 1, .init(one: "tortilla", many: "tortilla")),
    ("chips", 1, .init(one: "chip", many: "chips")),
    ("wafers", 3, .init(one: "wafer", many: "wafers")),
    ("knives", 2, nil),
    ("puppies", 2, nil),
    ("cherries", 5, .init(one: "cherry", many: "cherries")),
    ("patty", 1, .init(one: "patty", many: "patties")),
    ("tray", 1, .init(one: "tray", many: "trays")),
    ("key", 1, .init(one: "key", many: "key")),
    ("box", 1, .init(one: "box", many: "box")),
    ("fry", 1, .init(one: "fry", many: "fries")),
    ("egg", 1, .init(one: "egg", many: "eggs")),
    ("potato chip", 1, .init(one: "potato chip", many: "potato chip")), // two words printed as one: no plural made
    ("potato chip", 2, nil),
    ("cup dry", 2, nil),
    ("tbs", 3, .init(one: "tbs", many: "tbs")),
    ("oz", 2, .init(one: "oz", many: "oz")),
    ("glass", 2, .init(one: "glass", many: "glasses")),
    ("peaches", 2, .init(one: "peach", many: "peaches")),
    ("sandwiches", 2, .init(one: "sandwich", many: "sandwiches")),
    ("mixes", 2, .init(one: "mix", many: "mixes")),
    ("quizzes", 2, .init(one: "quizz", many: "quizzes")), // the page's rule drops "es" after "z"
    ("horses", 2, nil),
    ("shoes", 2, nil),
    ("bananas", 2, .init(one: "bananas", many: "bananas")),
    ("axis", 1, .init(one: "axis", many: "axis")),
    ("cookies", 0.5, .init(one: "cookie", many: "cookies")),
]

/// `[text, servingCount(text)]`.
private let servingCountCases: [(text: String, want: Double?)] = [
    ("3", 3), ("1.5", 1.5), ("1.25", 1.25), ("1.255", nil), ("1234", nil), ("007", 7), ("000", nil), ("0", nil), ("1/2", 0.5),
    ("10/3", 3.3333333333333335), ("1/0", nil), ("0/5", nil), ("99/99", 1), ("100/2", nil), ("1 1/2", 1.5), ("1 2/3", 1.6666666666666665),
    ("12 12/12", 13), ("1  1/2", nil), ("\u{BD}", 0.5), ("\u{BC}", 0.25), ("\u{BE}", 0.75), ("\u{2153}", 0.3333333333333333),
    ("\u{2154}", 0.6666666666666666), ("\u{BD}\u{BD}", nil), ("1\u{BD}", nil), ("200", 200), ("200.01", nil), ("201", nil),
    ("199.99", 199.99), (".5", nil), ("1.", nil), ("", nil), (" 1", nil), ("1 ", nil), ("+1", nil), ("-1", nil), ("1e2", nil),
    ("0x10", nil), ("\u{661}", nil),
]

@Test func theReadersAgreeWithThePageOnMoreShapes() {
    for (text, want) in countTextCases {
        #expect(Serving.readCountText(text) == want, "readCountText(\(String(reflecting: text)))")
    }
    for (name, count, want) in unitNameCases {
        #expect(Serving.servingUnitNames(name, count) == want, "servingUnitNames(\(name), \(count))")
    }
    for (text, want) in servingCountCases {
        #expect(Serving.servingCount(text) == want, "servingCount(\(String(reflecting: text)))")
    }
}

/// `[product, productServing(product)]`.
private let servingCases: [(product: Product, want: Serving.Size?)] = [
    (product(guess: ServingGuess(servingG: 40, servingText: "1 bar (40 g)")), .init(grams: 40, derived: false, unit: .init(one: "bar", many: "bars", g: 40), guess: true)),
    (product(guess: ServingGuess(servingG: 35, servingText: "")), .init(grams: 35, derived: false, unit: nil, guess: true)),
    (product(guess: ServingGuess(servingG: 30, servingText: "2 cookies")), .init(grams: 30, derived: false, unit: .init(one: "cookie", many: "cookies", g: 15), guess: true)),
    (product(servingG: 34, guess: ServingGuess(servingG: 40, servingText: "1 bar (40 g)")), .init(grams: 34, derived: false, unit: nil, guess: false)),
    (product(servingText: "3 cookies (34 g)", guess: ServingGuess(servingG: 40, servingText: "1 bar (40 g)")), .init(grams: 34, derived: true, unit: .init(one: "cookie", many: "cookies", g: 11.333333333333334), guess: false)),
    (product(servingText: "about a handful", guess: ServingGuess(servingG: 40, servingText: "2 bars (40 ml)")), .init(grams: 40, derived: false, unit: nil, guess: true)),
    (product(servingG: 0, servingText: "30 g"), .init(grams: 30, derived: true, unit: nil, guess: false)),
    (product(servingG: -5, servingText: "30 g"), .init(grams: 30, derived: true, unit: nil, guess: false)),
    (product(servingG: 34, servingText: "3 cookies (34.5 g)"), .init(grams: 34, derived: false, unit: .init(one: "cookie", many: "cookies", g: 11.333333333333334), guess: false)),
    (product(servingG: 20, servingText: "2 bars (20.5 g)"), .init(grams: 20, derived: false, unit: .init(one: "bar", many: "bars", g: 10), guess: false)),
    (product(servingG: 20, servingText: "2 bars (20.6 g)"), .init(grams: 20, derived: false, unit: nil, guess: false)),
    (product(servingG: 30, servingText: "2 bars"), .init(grams: 30, derived: false, unit: .init(one: "bar", many: "bars", g: 15), guess: false)),
    (product(servingG: 30, servingText: "2 cups dry"), .init(grams: 30, derived: false, unit: nil, guess: false)),
    (product(servingG: 355, servingText: "1 can (355 ml)", unit: "ml"), .init(grams: 355, derived: false, unit: .init(one: "can", many: "cans", g: 355), guess: false)),
    (product(servingText: "1 can (355 ml)", unit: "ml"), .init(grams: 355, derived: true, unit: .init(one: "can", many: "cans", g: 355), guess: false)),
    (product(servingText: "30 g", unit: "ml"), nil),
    (product(servingText: "30 g", unit: "kg"), .init(grams: 30, derived: true, unit: nil, guess: false)), // any unit but ml is grams
    (product(servingG: 34, servingText: "2 servings (60 g)"), .init(grams: 34, derived: false, unit: nil, guess: false)),
    (product(servingG: 1, servingText: ""), .init(grams: 1, derived: false, unit: nil, guess: false)), // the record's own is not held to 2 g
    (product(servingG: 240, servingText: "1 cup (240 ml)"), .init(grams: 240, derived: false, unit: nil, guess: false)),
]

@Test func productServingAgreesWithThePageOnGuessesUnitsAndAgreement() {
    for (p, want) in servingCases {
        #expect(Serving.productServing(p) == want, "\(p.servingG.map { JS.string($0) } ?? "nil") \(String(reflecting: p.servingText)) \(p.unit)")
    }
}

/// `[grams, per, amountText(grams, per)]`.
private let amountTextCases: [(grams: Double, per: Double, want: String)] = [
    (100, 34, "2.94"), (1, 8, "0.13"), (0.04, 1, "0"), (1, 3, "0.33"), (100, 3, "33.33"), (5, 0.1, "50"), (1e+22, 1, "1e+22"),
    (0, 34, "0"), (1, 0, "Infinity"), (354.9, 29.5735, "12"), (56.7, 28.3495, "2"),
]

/// `[n, lineNumber(n)]`.
private let lineNumberCases: [(n: Double, want: String)] = [
    (0.125, "0.13"), (2.125, "2.13"), (2.675, "2.67"), (1.005, "1"), (34, "34"), (28.3495, "28.35"), (1e+21, "1e+21"),
    (-1.005, "-1"), (0.001, "0"), (1.999, "2"), (0.995, "0.99"), (5000, "5000"), (-0.001, "0"), (0.0625, "0.06"),
]

/// `[x, digits, x.toFixed(digits)]`: the ties go up, from the double's exact value.
private let toFixedCases: [(x: Double, digits: Int, want: String)] = [
    (0.125, 2, "0.13"), (2.675, 2, "2.67"), (1.005, 2, "1.00"), (-0.0, 2, "0.00"), (-0.001, 2, "-0.00"), (-1.5, 0, "-2"), (2.5, 0, "3"),
    (0.5, 0, "1"), (1.45, 1, "1.4"), (1e+21, 2, "1e+21"), (999999999999999900000.0, 2, "999999999999999868928.00"),
    (1.7976931348623157e+308, 2, "1.7976931348623157e+308"), (.leastNonzeroMagnitude, 4, "0.0000"), (9007199254740992, 2, "9007199254740992.00"),
    (18446744073709556000.0, 0, "18446744073709555712"), (123.456, 4, "123.4560"), (.nan, 2, "NaN"), (.infinity, 2, "Infinity"),
    (-.infinity, 0, "-Infinity"), (0.00005, 4, "0.0001"), (1.0000000000000002, 4, "1.0000"), (4.35, 1, "4.3"), (0.0625, 3, "0.063"),
    (0, 0, "0"), (0, 4, "0.0000"), (9.99995, 4, "10.0000"), (99.995, 2, "100.00"), (0.000001, 4, "0.0000"), (1e-7, 0, "0"),
]

@Test func amountTextLineNumberAndToFixedRoundAsThePageDoes() {
    for (grams, per, want) in amountTextCases {
        #expect(Serving.amountText(grams, per) == want, "amountText(\(grams), \(per))")
    }
    for (n, want) in lineNumberCases {
        #expect(Serving.lineNumber(n) == want, "lineNumber(\(n))")
    }
    for (x, digits, want) in toFixedCases {
        #expect(JS.toFixed(x, digits) == want, "(\(x)).toFixed(\(digits))")
    }
}

private let p34 = product(servingG: 34, servingText: "3 cookies (34 g)")
private let p40 = product(servingG: 40, servingText: "3 cookies (40 g)")
private let pml = product(servingG: 355, servingText: "1 can (355 ml)", unit: "ml")

/// `[product, mode, n, grams, productPortion(product, mode, n, grams)]`.
private let portionCases: [(product: Product, mode: Serving.Mode, n: Double, grams: Double, want: String)] = [
    (p34, .servings, 0.99999, 34, "1 servings (34 g)"), // "serving" is chosen by the amount, not by what is shown
    (p34, .servings, 2.00005, 68, "2 servings (68 g)"),
    (p34, .servings, 1e+21, 5, "1e+21 servings (5 g)"),
    (p34, .servings, 1e-7, 0, "0 servings (0 g)"),
    (product(servingG: 34), .unit, 1, 11.3, "11.3 g"),
    (pml, .grams, 0, 354.9, "354.9 ml"),
    (p34, .oz, 0.0625, 1.8, "0.0625 oz (1.8 g)"),
    (p34, .servings, 0.00005, 0, "0.0001 servings (0 g)"),
    (p34, .grams, 0, 1e+21, "1e+21 g"),
    (pml, .unit, 2, 710, "2 cans (710 ml)"),
    (pml, .servings, 1, 355, "1 serving (355 ml)"),
    (p34, .unit, 3, 34, "3 cookies (34 g)"),
]

/// `[before, product, s, afterServingChange(before, product, s)]`.
private let changeCases: [(before: Product, after: Product, s: Amount, want: Amount)] = [
    (p34, p40, .init(mode: .servings, amount: "2.0"), .init(mode: .servings, amount: "2.0", exact: nil, note: "The serving is now 40 g, so 2.0 servings is 80 g.")),
    // The note quotes the amount as typed.
    (p34, p40, .init(mode: .servings, amount: " 1 "), .init(mode: .servings, amount: " 1 ", exact: nil, note: "The serving is now 40 g, so  1  serving is 40 g.")),
    (p34, p40, .init(mode: .servings, amount: "0x2"), .init(mode: .servings, amount: "0x2", exact: nil, note: "The serving is now 40 g, so 0x2 servings is 80 g.")),
    (p34, p40, .init(mode: .unit, amount: "1"), .init(mode: .unit, amount: "1", exact: nil, note: "The cookie is now 13.3 g, so 1 cookie is 13.3 g.")),
    (p34, product(), .init(mode: .unit, amount: "3"), .init(mode: .grams, amount: "34", exact: 34, note: "")),
    // Servings with no serving before or after: the count stays and becomes grams.
    (product(), product(), .init(mode: .servings, amount: "2"), .init(mode: .grams, amount: "2", exact: nil, note: "")),
    (p34, p40, .init(mode: .servings, amount: "2.94", exact: 100), .init(mode: .servings, amount: "2.5", exact: 100, note: "")),
    (p34, p40, .init(mode: .servings, amount: "0"), .init(mode: .servings, amount: "1", exact: nil, note: "")),
    (p34, p40, .init(mode: .servings, amount: "-1"), .init(mode: .servings, amount: "1", exact: nil, note: "")),
    (p34, product(servingG: 40, servingText: "3 cookies (40 g)", unit: "ml"), .init(mode: .oz, amount: "2"), .init(mode: .oz, amount: "2", exact: nil, note: "")),
    (p34, product(servingG: 34, servingText: "2 bars (34 g)"), .init(mode: .unit, amount: "3"), .init(mode: .unit, amount: "3", exact: nil, note: "The bar is now 17 g, so 3 bars is 51 g.")),
]

/// `[product, s, mode, switchUnit(product, s, mode)]`.
private let switchCases: [(product: Product, s: Amount, mode: Serving.Mode, want: Amount)] = [
    (pml, .init(mode: .grams, amount: "355"), .oz, .init(mode: .oz, amount: "12.004", exact: 355, note: "")),
    (pml, .init(mode: .oz, amount: "12"), .servings, .init(mode: .servings, amount: "0.9997", exact: 354.882, note: "")),
    (product(), .init(mode: .servings, amount: "2"), .grams, .init(mode: .grams, amount: "2", exact: nil, note: "")),
    (p34, .init(mode: .unit, amount: "6"), .servings, .init(mode: .servings, amount: "2", exact: 68, note: "")),
    (p34, .init(mode: .grams, amount: "abc"), .servings, .init(mode: .servings, amount: "abc", exact: nil, note: "")),
    (p34, .init(mode: .grams, amount: "0.04"), .servings, .init(mode: .servings, amount: "0", exact: 0.04, note: "")),
    (product(servingG: 34), .init(mode: .grams, amount: "100"), .unit, .init(mode: .unit, amount: "100", exact: 100, note: "")),
]

@Test func theAmountsUnitsAgreeWithThePageOnMoreCases() {
    for (p, mode, n, grams, want) in portionCases {
        #expect(Serving.productPortion(p, mode, n, grams) == want, "productPortion(\(mode), \(n), \(grams))")
    }
    for (before, after, s, want) in changeCases {
        #expect(Serving.afterServingChange(before: before, product: after, s) == want, "afterServingChange(\(s))")
    }
    for (p, s, mode, want) in switchCases {
        #expect(Serving.switchUnit(p, s, to: mode) == want, "switchUnit(\(s), \(mode))")
    }
}

/// `[product, s, eaten()]` from `viewProduct`.
private let eatenCases: [(product: Product, s: Amount, want: Serving.Eaten?)] = [
    (p34, .init(mode: .unit, amount: "2"), .init(n: 2, grams: 22.7, calories: 109, proteinG: 1.1, carbsG: 15.9, fatG: 4.5)),
    (pml, .init(mode: .grams, amount: "355"), .init(n: 355, grams: 355, calories: 1704, proteinG: 17.8, carbsG: 248.5, fatG: 71)),
    (p34, .init(mode: .grams, amount: ""), nil),
    (p34, .init(mode: .grams, amount: "0.04"), .init(n: 0.04, grams: 0, calories: 0, proteinG: 0, carbsG: 0, fatG: 0)), // a meal of 0 g
    (product(kcal: 250), .init(mode: .grams, amount: "1"), .init(n: 1, grams: 1, calories: 3, proteinG: 0.1, carbsG: 0.7, fatG: 0.2)),
    (product(servingG: 34, servingText: "3 cookies (34 g)", protein: 12.345, carbs: 67.89, fat: 1.005), .init(mode: .servings, amount: "2.94", exact: 100), .init(n: 2.94, grams: 100, calories: 480, proteinG: 12.3, carbsG: 67.9, fatG: 1)),
    (p34, .init(mode: .oz, amount: "4"), .init(n: 4, grams: 113.4, calories: 544, proteinG: 5.7, carbsG: 79.4, fatG: 22.7)),
    (product(), .init(mode: .servings, amount: "2"), nil),
]

/// `[product, s, the item "Add it" sends]`.
private let itemCases: [(product: Product, s: Amount, want: Serving.Item?)] = [
    (p34, .init(mode: .unit, amount: "2"), .init(name: "Cookies", portion: "2 cookies (22.7 g)", grams: 22.7, calories: 109, proteinG: 1.1, carbsG: 15.9, fatG: 4.5)),
    (pml, .init(mode: .servings, amount: "1"), .init(name: "Cookies", portion: "1 serving (355 ml)", grams: nil, calories: 1704, proteinG: 17.8, carbsG: 248.5, fatG: 71)),
    (product(servingG: 34, servingText: "3 cookies (34 g)", name: ""), .init(mode: .grams, amount: "50"), .init(name: "Unnamed product", portion: "50 g", grams: 50, calories: 240, proteinG: 2.5, carbsG: 35, fatG: 10)),
    (p34, .init(mode: .grams, amount: ""), nil),
]

/// `[product, s, the line under the calories]`.
private let eatenLineCases: [(product: Product, s: Amount, want: String)] = [
    (p34, .init(mode: .unit, amount: "2"), "22.7 g. Protein 1.1 g, carbs 15.9 g, fat 4.5 g."),
    (pml, .init(mode: .servings, amount: "1"), "355 ml. Protein 17.8 g, carbs 248.5 g, fat 71 g."),
    (product(servingG: 34, servingText: "3 cookies (34 g)", protein: 12.345), .init(mode: .grams, amount: "33.3"), "33.3 g. Protein 4.1 g, carbs 23.3 g, fat 6.7 g."),
]

@Test func whatTheAmountHoldsAndTheItemAddedToTheDay() {
    for (p, s, want) in eatenCases {
        #expect(Serving.eaten(p, s) == want, "eaten(\(s))")
    }
    for (p, s, want) in itemCases {
        #expect(Serving.item(p, s) == want, "item(\(s))")
    }
    for (p, s, want) in eatenLineCases {
        #expect(Serving.eaten(p, s).map { Serving.eatenLine(p, $0) } == want, "eatenLine(\(s))")
    }
}

/// `[product, unitChoices(product)]`.
private let choiceCases: [(product: Product, want: [Serving.Choice])] = [
    (product(servingG: 34, servingText: "3 aaaaaaa bbbbbbbs (34 g)"), [.init(value: .servings, label: "Servings"), .init(value: .unit, label: "Aaaaaaa bbbbbbbs"), .init(value: .grams, label: "Grams"), .init(value: .oz, label: "Ounces")]),
    (product(servingG: 34, servingText: "3 aaaaaaa bbbbbbbbs (34 g)"), [.init(value: .servings, label: "Servings"), .init(value: .unit, label: "Aaaaaaa bbbbbbb\u{2026}"), .init(value: .grams, label: "Grams"), .init(value: .oz, label: "Ounces")]),
    (product(unit: "ml"), [.init(value: .grams, label: "Millilitres"), .init(value: .oz, label: "Fluid ounces")]),
    (product(guess: ServingGuess(servingG: 40, servingText: "2 bars (40 g)")), [.init(value: .servings, label: "Servings"), .init(value: .unit, label: "Bars"), .init(value: .grams, label: "Grams"), .init(value: .oz, label: "Ounces")]),
    (product(servingG: 250, servingText: "1 glass", unit: "ml"), [.init(value: .servings, label: "Servings"), .init(value: .unit, label: "Glasses"), .init(value: .grams, label: "Millilitres"), .init(value: .oz, label: "Fluid ounces")]),
]

/// `[product, mode, unitNote(product, mode)]`.
private let noteCases: [(product: Product, mode: Serving.Mode, want: String)] = [
    (pml, .servings, "1 serving is 355 ml"),
    (product(servingG: 34), .unit, ""),
    (product(), .servings, ""),
    (product(servingG: 2.125), .servings, "1 serving is 2.13 g"), // toFixed's tie goes up, where C's printf goes to even
    (product(unit: "ml"), .grams, ""),
    (product(servingG: 250, servingText: "1 glass", unit: "ml"), .unit, "1 glass is 250 ml"),
    (product(servingG: 1000, servingText: "3 slices"), .unit, "1 slice is 333.3 g"),
]

@Test func theUnitListAndItsLineAgreeWithThePageOnMoreProducts() {
    for (p, want) in choiceCases {
        #expect(Serving.unitChoices(p) == want, "unitChoices(\(String(reflecting: p.servingText)))")
    }
    for (p, mode, want) in noteCases {
        #expect(Serving.unitNote(p, mode) == want, "unitNote(\(String(reflecting: p.servingText)), \(mode))")
    }
}

/// `[barcode, store_barcode, mine, source, guess_asked, serving_g, serving_text, a guess, asked]`.
private let askCases: [(barcode: String?, store: String?, mine: Bool, source: String, asked: Bool, servingG: Double?, text: String, guess: Bool, want: Bool)] = [
    ("0123456789012", nil, false, "off", false, nil, "", false, true),
    (nil, nil, false, "off", false, nil, "", false, false),
    ("", nil, false, "off", false, nil, "", false, false),
    ("0123456789012", "store", false, "off", false, nil, "", false, false),
    ("0123456789012", "", false, "off", false, nil, "", false, true),
    ("0123456789012", nil, true, "off", false, nil, "", false, false),
    ("0123456789012", nil, false, "usda", false, nil, "", false, true),
    ("0123456789012", nil, false, "label", false, nil, "", false, false),
    ("0123456789012", nil, false, "edit", false, nil, "", false, false),
    ("0123456789012", nil, false, "off", true, nil, "", false, false),
    ("0123456789012", nil, false, "off", false, 30, "", false, false),
    ("0123456789012", nil, false, "off", false, nil, "30 g", false, false),
    ("0123456789012", nil, false, "off", false, nil, "about a handful", false, true),
    ("0123456789012", nil, false, "off", false, nil, "", true, false),
]

/// `[s, the guess answered, the amount after, the guess kept]`: the page's `done` in askServingGuess.
private let guessCases: [(s: Amount, answer: ServingGuess?, want: Amount, kept: ServingGuess?)] = [
    (.init(mode: .grams, amount: ""), ServingGuess(servingG: 40, servingText: "1 bar (40 g)"), .init(mode: .servings, amount: "1", exact: nil, note: ""), ServingGuess(servingG: 40, servingText: "1 bar (40 g)")),
    (.init(mode: .grams, amount: "50"), ServingGuess(servingG: 40, servingText: "1 bar (40 g)"), .init(mode: .grams, amount: "50", exact: nil, note: ""), ServingGuess(servingG: 40, servingText: "1 bar (40 g)")),
    (.init(mode: .grams, amount: ""), nil, .init(mode: .grams, amount: "", exact: nil, note: ""), nil),
    (.init(mode: .oz, amount: ""), ServingGuess(servingG: 40, servingText: ""), .init(mode: .oz, amount: "", exact: nil, note: ""), ServingGuess(servingG: 40, servingText: "")),
    (.init(mode: .grams, amount: " "), ServingGuess(servingG: 40, servingText: ""), .init(mode: .grams, amount: " ", exact: nil, note: ""), ServingGuess(servingG: 40, servingText: "")),
]

@Test func theAIIsAskedForAServingOnlyForADatabasesProductWithNone() {
    for c in askCases {
        let p = Product(
            barcode: c.barcode, name: "Cookies", kcal100g: 480, protein100g: 5, carbs100g: 70, fat100g: 20, servingG: c.servingG,
            servingText: c.text, unit: "g", source: c.source, mine: c.mine, storeBarcode: c.store, guessAsked: c.asked,
            servingGuess: c.guess ? ServingGuess(servingG: 40, servingText: "") : nil
        )
        #expect(Serving.asksForGuess(p) == c.want, "\(c)")
    }
    let db = Product(
        barcode: "0123456789012", name: "Cookies", kcal100g: 480, protein100g: 5, carbs100g: 70, fat100g: 20, servingG: nil,
        servingText: "", unit: "g", source: "off"
    )
    for (s, answer, want, kept) in guessCases {
        var replied = db
        replied.guessAsked = true
        replied.servingGuess = answer
        let (p, amount) = Serving.afterGuess(db, s, answer: replied)
        #expect(amount == want, "\(s)")
        #expect(p.guessAsked)
        #expect(p.servingGuess == kept)
    }
}

/// `[source, barcode, creditParts(source, barcode)]`.
private let creditCases: [(source: String?, barcode: String?, want: [ProductInfo.CreditPart]?)] = {
    let off = { (href: String) -> [ProductInfo.CreditPart] in
        [
            .text("Contains information from "), .link(href: href, text: "Open Food Facts"),
            .text(" contributors, which is made available here under the "),
            .link(href: "https://opendatacommons.org/licenses/odbl/1-0/", text: "Open Database License (ODbL)"), .text("."),
        ]
    }
    return [
        ("off", "12 34\u{A}56", off("https://world.openfoodfacts.org/product/123456")),
        ("off", "\u{661}\u{662}", off("https://world.openfoodfacts.org/")), // \D: only ASCII digits are digits
        ("off", nil, off("https://world.openfoodfacts.org/")),
        ("off", "", off("https://world.openfoodfacts.org/")),
        ("usda", nil, [.text("Source: U.S. Department of Agriculture, Agricultural Research Service. "), .link(href: "https://fdc.nal.usda.gov/", text: "FoodData Central"), .text(".")]),
        ("label", "1", nil),
        ("OFF", "1", nil),
        (nil, "1", nil),
        ("", "1", nil),
    ]
}()

/// `[source, origin, mine, sourceText(p)]`.
private let sourceTextCases: [(source: String, origin: String?, mine: Bool, want: String)] = [
    ("edit", "label", true, "your own correction of a label another person photographed"),
    ("edit", "edit", true, "your own correction of your own correction"),
    ("edit", "", true, "your own correction"),
    ("x", nil, false, "your own correction"),
    ("label", nil, true, "a label you photographed"),
    ("label", nil, false, "a label another person photographed"),
    ("off", "usda", true, "Open Food Facts"),
    ("usda", nil, false, "USDA FoodData Central"),
    ("edit", "off", false, "your own correction of Open Food Facts"),
]

/// `[source, origin, creditSource(p)]`.
private let creditSourceCases: [(source: String, origin: String?, want: String)] = [("edit", "", ""), ("edit", nil, "edit"), ("off", "usda", "usda")]

/// `[name, productName(p)]`.
private let nameCases: [(name: String, want: String)] = [("", "Unnamed product"), (" ", " "), ("Cookies", "Cookies"), ("\u{A0}", "\u{A0}")]

/// `[product, the "Per 100 g" line]`.
private let per100LineCases: [(product: Product, want: String)] = [
    (product(), "Per 100 g: 480 kcal, protein 5 g, carbs 70 g, fat 20 g."),
    (product(servingText: "3 cookies (34 g)"), "Per 100 g: 480 kcal, protein 5 g, carbs 70 g, fat 20 g. Serving: 3 cookies (34 g)."),
    (product(kcal: 480.5), "Per 100 g: 481 kcal, protein 5 g, carbs 70 g, fat 20 g."),
    (product(servingText: "1 can", unit: "ml"), "Per 100 ml: 480 kcal, protein 5 g, carbs 70 g, fat 20 g. Serving: 1 can."),
    (product(kcal: 0.4, protein: 12.345), "Per 100 g: 0 kcal, protein 12.345 g, carbs 70 g, fat 20 g."),
    (product(unit: "kg"), "Per 100 g: 480 kcal, protein 5 g, carbs 70 g, fat 20 g."),
]

@Test func whatTheProductScreensSayAgreesWithThePage() {
    for (source, barcode, want) in creditCases {
        #expect(ProductInfo.creditParts(source: source, barcode: barcode) == want, "creditParts(\(String(describing: source)), \(String(reflecting: barcode)))")
    }
    for (source, origin, mine, want) in sourceTextCases {
        #expect(ProductInfo.sourceText(source: source, origin: origin, mine: mine) == want, "sourceText(\(source), \(String(describing: origin)))")
    }
    for (source, origin, want) in creditSourceCases {
        let p = Product(barcode: nil, name: "", kcal100g: 0, protein100g: 0, carbs100g: 0, fat100g: 0, servingG: nil, servingText: "", unit: "g", source: source, origin: origin)
        #expect(ProductInfo.creditSource(p) == want)
    }
    for (name, want) in nameCases {
        #expect(ProductInfo.productName(product(name: name)) == want)
    }
    for (p, want) in per100LineCases {
        #expect(ProductInfo.per100Line(p) == want)
    }
}

/// `[kcal, protein, carbs, fat, unit, per100Problem(p)]`.
private let per100Cases: [(kcal: Double, protein: Double, carbs: Double, fat: Double, unit: String, want: String)] = [
    (900.0000001, 10, 8, 6, "g", "That is 900 calories in 100 g, more than any food has. Check the calories and the serving size."), // says 900, which is allowed
    (900.5, 10, 8, 6, "g", "That is 901 calories in 100 g, more than any food has. Check the calories and the serving size."),
    (.nan, 10, 8, 6, "g", ""),
    (144, .nan, 101, 6, "g", ""), // Math.max with NaN is NaN
    (144, 100.0001, 8, 6, "g", "That is more than 100 g of protein, carbs or fat in 100 g. Check the numbers and the serving size."),
    (950, 10, 8, 6, "ml", "That is 950 calories in 100 ml, more than any food has. Check the calories and the serving size."),
    (144, 10, 8, 101, "kg", "That is more than 100 g of protein, carbs or fat in 100 kg. Check the numbers and the serving size."),
    (.infinity, 10, 8, 6, "g", "That is Infinity calories in 100 g, more than any food has. Check the calories and the serving size."),
    (144, 10, -500, 6, "g", ""),
    (901, 10, 8, 200, "g", "That is 901 calories in 100 g, more than any food has. Check the calories and the serving size."),
]

/// `[name, brand, serving_g, serving_text, unit, productProblem(p)]`.
private let problemCases: [(name: String, brand: String, servingG: Double?, text: String, unit: String, want: String)] = {
    let tooLong = "The name, brand and serving size as printed can each be at most 120 characters."
    let tray = "1 tray (374 g)"
    let r = { (s: String, n: Int) in String(repeating: s, count: n) }
    return [
        ("   ", "", 374, tray, "g", "Name the product."),
        (r("\u{1F600}", 61), "", 374, tray, "g", tooLong), // 122 UTF-16 units, 61 characters
        (r("\u{1F600}", 60), "", 374, tray, "g", ""),
        (r("e\u{301}", 60), "", 374, tray, "g", ""),
        (r("e\u{301}", 61), "", 374, tray, "g", tooLong),
        ("Chicken tray", "", .nan, tray, "g", "One serving can be at most 5,000 g. Check the serving size."),
        ("Chicken tray", "", 5000, tray, "g", ""),
        ("Chicken tray", "", 5000.0001, tray, "g", "One serving can be at most 5,000 g. Check the serving size."),
        ("Chicken tray", "", -1, tray, "g", "One serving can be at most 5,000 g. Check the serving size."),
        ("Chicken tray", "", 0, tray, "g", "One serving can be at most 5,000 g. Check the serving size."),
        ("Chicken tray", "", 0, tray, "ml", "One serving can be at most 5,000 ml. Check the serving size."),
        ("Chicken tray", "", 0, tray, "kg", "One serving can be at most 5,000 g. Check the serving size."),
        ("Chicken tray", r("\u{A0}", 121), 374, tray, "g", ""),
        ("Chicken tray", "", 374, " " + r("s", 120) + " ", "g", ""),
        ("\u{3000}", "", 374, tray, "g", "Name the product."),
        ("\u{180E}", "", 374, tray, "g", ""), // not white space to JavaScript's trim
        ("Chicken tray", "", nil, tray, "g", ""),
        ("Chicken tray", "", .infinity, tray, "g", "One serving can be at most 5,000 g. Check the serving size."),
    ]
}()

@Test func theChecksOnAProductsNumbersAgreeWithThePage() {
    for (kcal, protein, carbs, fat, unit, want) in per100Cases {
        let p = Product(barcode: nil, name: "Chicken tray", kcal100g: kcal, protein100g: protein, carbs100g: carbs, fat100g: fat, servingG: 374, servingText: "", unit: unit, source: "label")
        #expect(ProductInfo.per100Problem(p) == want, "per100Problem(\(kcal), \(protein), \(carbs), \(fat), \(unit))")
    }
    for (name, brand, servingG, text, unit, want) in problemCases {
        let p = Product(barcode: nil, name: name, brand: brand, kcal100g: 144, protein100g: 10, carbs100g: 8, fat100g: 6, servingG: servingG, servingText: text, unit: unit, source: "label")
        #expect(ProductInfo.productProblem(p) == want, "productProblem(\(String(reflecting: name)), \(String(describing: servingG)), \(unit))")
    }
}

// MARK: - The product as the server sends it (productOut in server/barcode-routes.js)

@Test func aProductDecodesAsTheServerSendsIt() throws {
    let decoder = JSONDecoder()
    let guessed = try decoder.decode(Product.self, from: Data(#"""
        {"barcode":"0051500255162","name":"Creamy peanut butter","brand":"Jif","kcal_100g":588,"protein_100g":24,"carbs_100g":21.9,
         "fat_100g":51,"serving_g":null,"serving_text":"","unit":"g","source":"off","mine":false,"guess_asked":true,
         "serving_guess":{"serving_g":32,"serving_text":"2 tbsp (32 g)"}}
        """#.utf8))
    #expect(guessed.barcode == "0051500255162")
    #expect(guessed.kcal100g == 588 && guessed.carbs100g == 21.9)
    #expect(guessed.servingG == nil)
    #expect(guessed.origin == nil && guessed.storeBarcode == nil)
    #expect(guessed.guessAsked)
    #expect(guessed.servingGuess == ServingGuess(servingG: 32, servingText: "2 tbsp (32 g)"))
    #expect(Serving.productServing(guessed)?.guess == true)

    // Asked, with no answer: the guess is null.
    let refused = try decoder.decode(Product.self, from: Data(#"""
        {"barcode":"00000000","name":"","brand":"","kcal_100g":100,"protein_100g":1,"carbs_100g":2,"fat_100g":3,"serving_g":null,
         "serving_text":"","unit":"ml","source":"usda","origin":"off","mine":true,"store_barcode":"store","guess_asked":true,"serving_guess":null}
        """#.utf8))
    #expect(refused.guessAsked && refused.servingGuess == nil)
    #expect(refused.origin == "off" && refused.storeBarcode == "store" && refused.mine)

    // Never asked: neither key is sent.
    let plain = try decoder.decode(Product.self, from: Data(#"""
        {"barcode":"0051500255162","name":"Jif","brand":"","kcal_100g":588,"protein_100g":24,"carbs_100g":22,"fat_100g":51,
         "serving_g":32,"serving_text":"2 tbsp (32 g)","unit":"g","source":"off","mine":false}
        """#.utf8))
    #expect(!plain.guessAsked && plain.servingGuess == nil)
    #expect(plain.servingG == 32)

    // What it encodes reads back the same.
    for p in [guessed, refused, plain] {
        #expect(try decoder.decode(Product.self, from: JSONEncoder().encode(p)) == p)
    }
    // A field the server always sends is required.
    #expect(throws: DecodingError.self) {
        try decoder.decode(Product.self, from: Data(#"{"barcode":"1","name":"x","brand":"","protein_100g":1,"carbs_100g":1,"fat_100g":1,"serving_text":"","unit":"g","source":"off","mine":false}"#.utf8))
    }
}

// MARK: - Seeded inputs, compared with the page's answers

/// FNV-1a, 32 bits, over the UTF-8 of the text.
private func fnv(_ text: String) -> UInt32 {
    var h: UInt32 = 2166136261
    for b in text.utf8 { h = (h ^ UInt32(b)) &* 16777619 }
    return h
}

/// Compares each block's digest with the page's, and prints a block that differs, to set beside
/// `node ios/Packages/SnapLogCore/Scripts/serving-digests.mjs <set> <block>`. That script builds the
/// same inputs and prints the page's digests; after a change to the page, paste them here.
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

private let fuzzCounts = ["1", "2", "3", "0", "15", "200", "201", "1.5", "0.125", "1/2", "1 1/2", "10/3", "5/0", "½", "⅓", "1½", "one", "2-3", "3x", "007", "1.", ".5"]
private let fuzzNames = [
    "cookie", "cookies", "cup", "cups", "tbsp", "slice", "slices", "bar", "bars", "can", "cans", "piece", "pieces", "berries", "berry",
    "potatoes", "loaves", "glass", "glasses", "boxes", "fries", "pies", "series", "cup dry", "cups dry", "potato chips", "potato chip",
    "serving", "servings", "serv", "box", "package", "fl oz", "oz", "men", "pizza", "chocolate chip cookies", "COOKIES", "Cookies",
    "\u{212A}iwis", "kiwis", "x", "aaaaaaaaaaaaaa bbbbbbbbb", "aaaaaaaaaaaaaaa", "tortillas", "classes", "buses", "dishes", "sandwich",
    "candy", "tray", "key",
]
private let fuzzWeights = [
    "30", "34", "2", "1.9", "1.95", "2.05", "1.000", "34.500", "30.000", "125.250", "0.4", "5000", "5000.04", "5000.05", "5001", "354.9",
    "28.3", "1e3", "0x1e", "\u{661}\u{662}", "\u{FF13}\u{FF10}", "34.123", "100.000",
]
private let fuzzUnits = ["g", "gr", "gm", "gram", "grams", "gramm", "ml", "mL", "millilitres", "milliliter", "G", "GRAMS", "oz", "kg", "gs"]
private let fuzzSpaces = ["", " ", "  ", "\u{A0}", "\t"]
private let fuzzPrefixes = ["", "", "about ", "approx. ", "approx.", "approximately ", "About\u{A0}", "about"]
private let fuzzSoup = ["0", "3", "30", "34.5", "½", " ", "(", ")", "/", "-", "g", "ml", "oz", "cookies", "cup", "about ", "each", "x", "and", ",", "\u{A0}", "\u{212A}", "serving", "box"]

/// One serving text: a shape a label prints, bent, or a soup of pieces (`servingText` in the script).
private func fuzzText(_ r: inout Seeded) -> String {
    let kind = Int((r.next() * 6).rounded(.down))
    let count = r.pick(fuzzCounts)
    let name = r.pick(fuzzNames)
    let weight = r.pick(fuzzWeights)
    let unit = r.pick(fuzzUnits)
    let sp = r.pick(fuzzSpaces)
    let pre = r.pick(fuzzPrefixes)
    switch kind {
    case 0: return "\(pre)\(count)\(sp)\(name) (\(weight)\(sp)\(unit))"
    case 1: return "\(weight)\(sp)\(unit) (\(pre)\(count) \(name))"
    case 2: return "\(pre)\(weight)\(sp)\(unit)"
    case 3: return "\(pre)\(count)\(sp)\(name)"
    case 4: return "\(count) \(name)\(sp)\(weight) \(unit)"
    default:
        var t = ""
        let n = 1 + Int((r.next() * 8).rounded(.down))
        for _ in 0..<n { t += r.pick(fuzzSoup) }
        return t
    }
}

private func text(_ x: Double?) -> String { x.map { JS.string($0) } ?? "null" }

@Test func twentyThousandServingTextsAreReadAsThePageReadsThem() {
    var rnd = Seeded(2026)
    var lines: [String] = []
    for _ in 0..<20000 {
        let t = fuzzText(&rnd)
        let r = Serving.readServingText(t).map { "\(JS.string($0.grams))/\($0.unit)/\(text($0.count))/\($0.name ?? "null")" } ?? "null"
        let c = Serving.readCountText(t).map { "\(JS.string($0.count))/\($0.name)" } ?? "null"
        lines.append("\(r) \(c)")
    }
    #expect(lines.filter { !$0.hasPrefix("null null") }.count == 1758)
    expectDigests("readers", lines, blockSize: 1000, [
        0x4EDDB886, 0xDF168E44, 0x89F67048, 0x40DF8092, 0x94199BE8, 0x67D2C26F, 0xF34ECE3F, 0x66D68BC7, 0xC421DE22, 0x2B9A4BC7,
        0x8884F799, 0x1F5EDD0F, 0x8D84EAF4, 0xBE88156E, 0x181276FB, 0xFF9EA8BF, 0x2A522AAB, 0x38730991, 0x511F1288, 0xFFC62D8F,
    ])
}

@Test func threeThousandProductsGiveThePagesAmountScreen() {
    let servingGs: [Double?] = [nil, 0, 2.125, 28.3, 30, 34, 40, 240, 355, 5000]
    let amounts = ["", "0", "1", "2", "2.94", "0.5", " 1 ", "1e2", "0x10", "-1", "abc", "100", "1.00001", "0.99999", "120"]
    let guesses: [ServingGuess?] = [nil, ServingGuess(servingG: 40, servingText: "1 bar (40 g)"), ServingGuess(servingG: 35, servingText: ""), ServingGuess(servingG: 30, servingText: "2 cookies")]
    let exacts: [Double?] = [nil, nil, 100, 34.5]
    let kcals: [Double] = [480, 0, 33.3, 899.95]
    let macros: [[Double]] = [[5, 70, 20], [0.05, 0.15, 0.25], [12.345, 67.89, 1.005]]
    let modes = Serving.Mode.allCases
    func size(_ sv: Serving.Size?) -> String {
        guard let sv else { return "null" }
        return "\(JS.string(sv.grams))/\(sv.derived)/\(sv.unit.map { "\($0.one),\($0.many),\(JS.string($0.g))" } ?? "null")/\(sv.guess)"
    }
    func state(_ s: Amount) -> String { "\(s.mode.rawValue)/\(s.amount)/\(text(s.exact))/\(s.note)" }
    func eaten(_ e: Serving.Eaten?) -> String {
        guard let e else { return "null" }
        return [e.n, e.grams, e.calories, e.proteinG, e.carbsG, e.fatG].map { JS.string($0) }.joined(separator: "/")
    }
    let plain = product()
    let forty = product(servingG: 40, servingText: "3 cookies (40 g)")
    var rnd = Seeded(99)
    var lines: [String] = []
    for _ in 0..<3000 {
        let servingG = rnd.pick(servingGs)
        let servingText = fuzzText(&rnd)
        let unit = rnd.next() < 0.3 ? "ml" : "g"
        let guess = rnd.pick(guesses)
        let amount = rnd.pick(amounts)
        let mode = rnd.pick(modes)
        let exact = rnd.pick(exacts)
        let kcal = rnd.pick(kcals)
        let m = rnd.pick(macros)
        let p = product(servingG: servingG, servingText: servingText, unit: unit, kcal: kcal, protein: m[0], carbs: m[1], fat: m[2], guess: guess)
        let s = Amount(mode: mode, amount: amount, exact: exact)
        let grams = Serving.amountGrams(p, s)
        lines.append([
            size(Serving.productServing(p)),
            Serving.unitChoices(p).map { "\($0.value.rawValue):\($0.label)" }.joined(separator: ","),
            modes.map { Serving.unitNote(p, $0) }.joined(separator: ";"),
            modes.map { JS.string(Serving.gramsPer(p, $0)) }.joined(separator: ";"),
            state(Serving.productStart(p)),
            JS.string(grams),
            modes.map { state(Serving.switchUnit(p, s, to: $0)) }.joined(separator: ";"),
            Serving.productPortion(p, mode, Numbers.num(amount), Numbers.round1(grams)),
            eaten(Serving.eaten(p, s)),
            state(Serving.afterServingChange(before: plain, product: p, s)),
            state(Serving.afterServingChange(before: p, product: forty, s)),
        ].joined(separator: " | "))
    }
    expectDigests("products", lines, blockSize: 500, [0xCB4D9D1C, 0x66D7B1E7, 0x9E8012EF, 0x36833BA9, 0xD302AE16, 0x871928C0])
}

@Test func twentyThousandNumbersAreWrittenAsThePageWritesThem() {
    let scales: [Double] = [1e-20, 1e-12, 1e-7, 1e-5, 0.001, 0.1, 1, 10, 1000, 1e6, 1e12, 1e17, 1e19, 1e20, 1e21, 1e22]
    let pow2: [Double] = [1, 2, 4, 8, 16, 32, 64, 128, 1024, 4096]
    let pers: [Double] = [34, 28.3495, 29.5735, 11.333333333333334, 500, 5000, 0.1, 3]
    var rnd = Seeded(4242)
    var lines: [String] = []
    for _ in 0..<20000 {
        let kind = Int((rnd.next() * 4).rounded(.down))
        let x: Double
        switch kind {
        case 0: x = (rnd.next() * 2 - 1) * rnd.pick(scales)
        case 1: x = (rnd.next() * 100000).rounded(.down) / rnd.pick(pow2)
        case 2: x = (rnd.next() * 1e6).rounded(.down) / 1000
        default: x = (rnd.next() - 0.5) * 1e22
        }
        let grams = Numbers.round1(1 + rnd.next() * 1500)
        let per = rnd.pick(pers)
        let fixed = (0...4).map { JS.toFixed(x, $0) }.joined(separator: ",")
        lines.append("\(fixed) \(Serving.lineNumber(x)) \(Serving.amountText(grams, per)) \(Serving.amountText(abs(x), per))")
    }
    expectDigests("numbers", lines, blockSize: 1000, [
        0x312693C6, 0xE3864CCA, 0xEB1265D2, 0x82C6FA39, 0x3BF80298, 0x2802B280, 0x740DB630, 0x45CDF50F, 0x05990B7E, 0xBA4FBD25,
        0xA3B4A839, 0xF980952C, 0x7FB8C2C5, 0xCF25A276, 0x4381DB61, 0xDED2D439, 0x231B49E5, 0x0151F293, 0x25D20893, 0xFFE8C22B,
    ])
}

@Test func twoThousandFormsOpenAndSaveAsThePagesDo() {
    let servingGs: [Double?] = [nil, 0, 2.125, 28.3, 30, 34, 40, 240, 355, 5000]
    let guesses: [ServingGuess?] = [nil, ServingGuess(servingG: 40, servingText: "1 bar (40 g)"), ServingGuess(servingG: 35, servingText: "")]
    let kcals: [Double] = [480, 0, 33.3, 120, 899.95, 900, 900.4, 900.5, 950]
    let macros: [[Double]] = [[5, 70, 20], [0.05, 0.15, 0.25], [12.345, 67.89, 1.005], [100, 0, 0], [22, 22, 50], [0, 100.01, 0], [0, 0, 101]]
    let whose: [(source: String, mine: Bool)] = [("off", false), ("usda", false), ("label", true), ("label", false), ("edit", true)]
    // What is typed over a field, or nil to keep what the form opened with.
    let names: [String?] = [nil, nil, "  Oats  ", "   ", "Granola bar", "Ünïcödé 🥜"]
    let brands: [String?] = [nil, nil, "", "  Acme  "]
    let units: [String?] = [nil, nil, "g", "ml"]
    let kcalsTyped: [String?] = [
        nil, nil, nil, nil, nil, "0", "-0", "0.5", ".5", "12.345", "100", "899.95", "900", "1e2", "1.0", "007", "900.4", "900.5", "950", "1e3",
    ]
    let macrosTyped: [String?] = [nil, nil, nil, nil, nil, "0", "-0", "0.5", ".5", "12.345", "100", "1e2", "1.0", "007", "99.99", "100.01", "101"]
    let servings: [String?] = [nil, nil, "", "0", "-0", "30", "0.5", "5000", "5001", "1e2"]
    let printed: [String?] = [nil, nil, "", "  2 tbsp  "]
    let typedFields: [WritableKeyPath<ProductEditForm, String>] = [\.name, \.brand, \.kcal, \.protein, \.carbs, \.fat, \.servingG, \.servingText, \.unit]
    func fields(_ f: ProductEditForm) -> String {
        [f.name, f.brand, f.kcal, f.protein, f.carbs, f.fat, f.servingG, f.servingText, f.unit].joined(separator: "/")
    }
    // What Save does: the body sent, or the page's words instead. Every number typed here is one Safari
    // passes, so nothing stops before the page's own check.
    func saved(_ p: Product, _ f: ProductEditForm) -> String {
        switch f.check(for: p) {
        case .send(let b):
            return [
                b.name, b.brand, JS.string(b.kcal100g), JS.string(b.protein100g), JS.string(b.carbs100g), JS.string(b.fat100g),
                b.servingG.map { JS.string($0) } ?? "null", b.servingText, b.unit, b.source,
            ].joined(separator: "/")
        case .refused(let words, .none):
            return "refused \(words)"
        case let stopped:
            return "stopped before the page's check: \(stopped)"
        }
    }
    var rnd = Seeded(213)
    var lines: [String] = []
    for _ in 0..<2000 {
        let servingG = rnd.pick(servingGs)
        let servingText = fuzzText(&rnd)
        let unit = rnd.next() < 0.3 ? "ml" : "g"
        let guess = rnd.pick(guesses)
        let kcal = rnd.pick(kcals)
        let m = rnd.pick(macros)
        let owner = rnd.pick(whose)
        var p = product(servingG: servingG, servingText: servingText, unit: unit, kcal: kcal, protein: m[0], carbs: m[1], fat: m[2], guess: guess)
        p.barcode = "0051500255162"
        p.source = owner.source
        p.mine = owner.mine
        let opened = ProductEditForm(p)
        var changed = opened
        let changes = [names, brands, kcalsTyped, macrosTyped, macrosTyped, macrosTyped, servings, printed, units].map { rnd.pick($0) }
        for (path, typed) in zip(typedFields, changes) {
            if let typed { changed[keyPath: path] = typed }
        }
        lines.append([fields(opened), saved(p, opened), saved(p, changed)].joined(separator: " | "))
    }
    expectDigests("edits", lines, blockSize: 500, [0xEABB58FB, 0x89006922, 0xF51B87C9, 0x79822CAB])
}

@Test func twoThousandLabelsAreReadAndSavedAsThePageDoes() {
    let namesRead = ["", "Crunchy granola", "  Oats  ", "Sample peanut butter (fake AI)", String(repeating: "x", count: 120)]
    let brandsRead = ["", "Hill Farm", " Acme "]
    let amountsRead: [Double] = [0, 0, 0.5, 2.125, 28.3, 32, 40, 55, 240, 355, 5000]
    let kcalsRead: [Double] = [0, 190, 260, 0.5, 33.3, 899.95, 1234, 100000]
    let macrosRead: [[Double]] = [[7, 8, 16], [0, 0, 0], [2.5, 27, 2.5], [50, 50, 50], [0.05, 0.15, 0.25], [10000, 0, 0], [12.345, 67.89, 1.005]]
    let notes = ["", "The fat line is blurred."]
    // What is typed over a field, or nil to keep what the form opened with.
    let names: [String?] = [nil, nil, nil, "", "  Oats  ", "   ", "Granola bar", "Ünïcödé 🥜", String(repeating: "y", count: 120)]
    let brands: [String?] = [nil, nil, "", "  Acme  "]
    let printed: [String?] = [nil, nil, "", "  2 tbsp (32g)  "]
    let amounts: [String?] = [nil, nil, nil, nil, "", "0", "-0", "0.5", "32", "1e2", "5000", "5000.01", "5001", "007", ".5"]
    let units: [String?] = [nil, nil, "g", "ml"]
    let kcals: [String?] = [nil, nil, nil, nil, "", "0", "-0", "190", "0.5", "12.345", "1e3", "900", "100000"]
    let macros: [String?] = [nil, nil, nil, nil, "", "0", "-0", "7", "2.5", "50", "100", "101", "10000"]
    let typedFields: [WritableKeyPath<LabelForm, String>] = [
        \.name, \.brand, \.servingText, \.servingAmount, \.servingUnit, \.calories, \.protein, \.carbs, \.fat,
    ]
    let fieldNames: [LabelForm.Field: String] = [
        .name: "name", .servingAmount: "serving_amount", .calories: "calories", .protein: "protein_g", .carbs: "carbs_g", .fat: "fat_g",
    ]
    func fields(_ f: LabelForm) -> String {
        [f.name, f.brand, f.servingText, f.servingAmount, f.servingUnit, f.calories, f.protein, f.carbs, f.fat, f.notes].joined(separator: "/")
    }
    func numbers(_ name: String, _ brand: String, _ kcal: Double, _ protein: Double, _ carbs: Double, _ fat: Double, _ servingG: Double?,
                 _ servingText: String, _ unit: String, _ source: String) -> [String] {
        [name, brand, JS.string(kcal), JS.string(protein), JS.string(carbs), JS.string(fat), servingG.map { JS.string($0) } ?? "null", servingText, unit, source]
    }
    // What the button does: Safari stopping on an empty field, the page's words, the PUT sent, or the food
    // shown. Every number typed here is one Safari passes, so nothing else stops before the page's check.
    func saved(_ barcode: String?, _ f: LabelForm) -> String {
        switch f.check(barcode: barcode) {
        case .missing(let field):
            return "safari \(fieldNames[field] ?? "")"
        case .refused(let words, .none):
            return "refused \(words)"
        case .save(let b):
            let sent = numbers(b.name, b.brand, b.kcal100g, b.protein100g, b.carbs100g, b.fat100g, b.servingG, b.servingText, b.unit, b.source)
            return "PUT \(ProductEditBody.path(barcode ?? "")) \(sent.joined(separator: "/"))"
        case .food(let p):
            let shown = numbers(p.name, p.brand, p.kcal100g, p.protein100g, p.carbs100g, p.fat100g, p.servingG, p.servingText, p.unit, p.source)
            return "food \((shown + [p.barcode ?? "null", String(p.mine)]).joined(separator: "/"))"
        case let stopped:
            return "stopped by Safari's number check: \(stopped)"
        }
    }
    var rnd = Seeded(316)
    var lines: [String] = []
    for _ in 0..<2000 {
        let isLabel = rnd.next() < 0.85
        let name = rnd.pick(namesRead)
        let brand = rnd.pick(brandsRead)
        let servingText = fuzzText(&rnd)
        let amount = rnd.pick(amountsRead)
        let unit = rnd.next() < 0.3 ? "ml" : "g"
        let kcal = rnd.pick(kcalsRead)
        let m = rnd.pick(macrosRead)
        let note = rnd.pick(notes)
        let read = LabelRead(
            isLabel: isLabel, name: name, brand: brand, servingText: servingText, servingAmount: amount, servingUnit: unit,
            calories: kcal, proteinG: m[0], carbsG: m[1], fatG: m[2], notes: note
        )
        // Refused, the person types the label in from an empty form.
        let opened = read.refusal == nil ? LabelForm(read) : LabelForm()
        var changed = opened
        let changes = [names, brands, printed, amounts, units, kcals, macros, macros, macros].map { rnd.pick($0) }
        for (path, typed) in zip(typedFields, changes) {
            if let typed { changed[keyPath: path] = typed }
        }
        lines.append([
            read.refusal.map { "refused \($0)" } ?? fields(opened),
            saved("4006381333931", opened), saved("4006381333931", changed), saved(nil, opened), saved(nil, changed),
        ].joined(separator: " | "))
    }
    expectDigests("labels", lines, blockSize: 500, [0xE3285A37, 0xDED1AFBB, 0x6C6C6F16, 0x9E0F27A8])
}
