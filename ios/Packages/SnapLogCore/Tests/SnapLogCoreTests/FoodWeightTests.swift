import SnapLogCore
import Testing

// The weight of the food given with a photo (issue #157). The rows are test/analyze.test.js's, in
// its order ("the weight field's unit becomes grams in one place, with the exact factors" and "a reply
// far from the weight given is shown beside it and never rescaled"), then more odd ones after the
// marked line. Every expected value was read from Node 22 running public/app.js's own functions.

private let notANumber = FoodWeight.Reading.error(FoodWeight.notANumber)
private let outOfRange = FoodWeight.Reading.error(FoodWeight.outOfRange)

/// `[value, unit, weightInGrams(value, unit)]`; nil is null in the page.
private let weightInGramsCases: [(value: String?, unit: String?, reading: FoodWeight.Reading?)] = [
    ("", "g", nil),
    ("   ", "oz", nil),
    ("350", "g", .grams(350.0)),
    ("350,5", "g", .grams(350.5)),
    (" 12 ", "g", .grams(12.0)),
    ("12.5", "g", .grams(12.5)),
    ("12,5", "g", .grams(12.5)),
    ("1.", "g", .grams(1.0)),
    (".5", "g", .grams(0.5)),
    ("abc", "g", notANumber),
    ("1e3", "g", notANumber),
    ("0x10", "g", notANumber),
    ("-1", "g", notANumber),
    ("+1", "g", notANumber),
    ("1.2.3", "g", notANumber),
    ("1,2,3", "g", notANumber),
    ("1 000", "g", notANumber),
    ("12g", "g", notANumber),
    (".", "g", notANumber),
    (",", "g", notANumber),
    ("\u{663}", "g", notANumber),
    ("0.001", "g", outOfRange),
    ("0.01", "g", .grams(0.01)),
    ("1", "oz", .grams(28.35)),
    ("12", "oz", .grams(340.19)),
    ("1", "lb", .grams(453.59)),
    ("44.092", "lb", .grams(19999.79)),
    ("20000", "g", .grams(20000.0)),
    ("0", "g", outOfRange),
    ("20001", "g", outOfRange),
    ("705.5", "oz", outOfRange),
    ("44.1", "lb", outOfRange),
    ("1", "stone", outOfRange),
    // ---- not in the JavaScript tests
    (nil, "g", nil),
    ("1", nil, outOfRange),
    ("abc", "stone", notANumber),
    ("\u{A0}12\u{A0}", "g", .grams(12.0)),
    ("12\u{A}", "g", .grams(12.0)),
    ("1" + String(repeating: "0", count: 400), "g", outOfRange),
    ("0.005", "g", .grams(0.01)),
    ("0.004", "g", outOfRange),
    ("00012", "oz", .grams(340.19)),
]

/// `[weightG, the foods' grams, weightMismatch(weightG, items)]`; nil is null in the page.
private let weightMismatchCases: [(weightG: Double?, grams: [Double?], line: String)] = [
    (nil, [100.0], ""),
    (350.0, [170.0, 158.0, 22.0], ""),
    (350.0, [170.0, 158.0, 50.0], ""),
    (350.0, [nil, nil], ""),
    (350.0, [1000.0, 158.0, nil], ""),
    (350.0, [1000.0, 158.0, 0.0], ""),
    (350.0, [170.0, 158.0, 156.0], "You gave 350 g, and the foods below add up to 484 g. The AI's numbers are as it gave them; change the weights if they are off."),
    (350.0, [100.0], "You gave 350 g, and the foods below add up to 100 g. The AI's numbers are as it gave them; change the weights if they are off."),
    // ---- not in the JavaScript tests
    (350.0, [], ""),
    (0.0, [100.0], ""),
    (-5.0, [100.0], ""),
    (.nan, [100.0], ""),
    (350.0, [385.0], ""),
    (350.0, [385.01], "You gave 350 g, and the foods below add up to 385 g. The AI's numbers are as it gave them; change the weights if they are off."),
    (350.0, [315.0], ""),
    (350.0, [314.99], "You gave 350 g, and the foods below add up to 315 g. The AI's numbers are as it gave them; change the weights if they are off."),
    (12.345, [0.11, 0.12], "You gave 12.3 g, and the foods below add up to 0.2 g. The AI's numbers are as it gave them; change the weights if they are off."),
    // A weight the field accepts (0.01 g and up) that rounds to 0 at one place is said as 0 g.
    (0.04, [1.0], "You gave 0 g, and the foods below add up to 1 g. The AI's numbers are as it gave them; change the weights if they are off."),
    (453.59, [1e+21], "You gave 453.6 g, and the foods below add up to 1e+21 g. The AI's numbers are as it gave them; change the weights if they are off."),
    (350.0, [-5.0, 100.0], ""),
]

@Test func theUnitBecomesGramsInOnePlaceWithTheExactFactors() {
    #expect(FoodWeight.units.map(\.id) == ["g", "oz", "lb"])
    #expect(FoodWeight.units.map(\.grams) == [1, 28.349523125, 453.59237])
    #expect(FoodWeight.maxGrams == 20000)
    for (value, unit, want) in weightInGramsCases {
        #expect(
            FoodWeight.weightInGrams(value, unit: unit) == want,
            "weightInGrams(\(String(reflecting: value)), \(String(reflecting: unit)))"
        )
    }
}

@Test func aReplyFarFromTheWeightGivenIsSaidBesideIt() {
    for (weightG, grams, want) in weightMismatchCases {
        let items = grams.map { Food(grams: $0) }
        #expect(FoodWeight.weightMismatch(weightG, items) == want, "weightMismatch(\(String(describing: weightG)), \(grams))")
    }
}
