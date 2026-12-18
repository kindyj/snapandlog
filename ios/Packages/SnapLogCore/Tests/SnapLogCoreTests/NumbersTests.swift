import SnapLogCore
import Testing

// `round1`, `round2` and `num` from public/app.js. The JavaScript tests use them only inside other
// functions, so these rows were read from Node 22 running the page's own functions.

/// `[n, round1(n), round2(n)]`.
private let roundingCases: [(number: Double, round1: Double, round2: Double)] = [
    (0.05, 0.1, 0.05),
    (0.15, 0.2, 0.15),
    (1.005, 1.0, 1.0),
    (2.675, 2.7, 2.68),
    (350.246, 350.2, 350.25),
    (-0.04, -0.0, -0.04),
    (-0.05, -0.0, -0.05),
    (1e-9, 0.0, 0.0),
    (28.349523125, 28.3, 28.35),
    (453.59237, 453.6, 453.59),
]

/// `num(text)` for what is typed into a field.
private let numTextCases: [(text: String, num: Double)] = [
    ("", 0.0),
    (" ", 0.0),
    ("12", 12.0),
    ("-1", 0.0),
    ("abc", 0.0),
    ("0x10", 16.0),
    ("1e3", 1000.0),
    ("Infinity", 0.0),
    ("-0", -0.0),
    (" 7 ", 7.0),
    ("12.5", 12.5),
    ("1,5", 0.0),
]

/// `num(v)` for a number the server sent; nil is both null and undefined.
private let numValueCases: [(value: Double?, num: Double)] = [
    (nil, 0.0),
    (0.0, 0.0),
    (-0.0, -0.0),
    (-1.0, 0.0),
    (2.5, 2.5),
    (.nan, 0.0),
    (.infinity, 0.0),
    (-.infinity, 0.0),
    (1e+308, 1e+308),
]

@Test func round1AndRound2AreMathRoundAtOneAndTwoPlaces() {
    for (number, one, two) in roundingCases {
        #expect(same(Numbers.round1(number), one), "round1(\(number))")
        #expect(same(Numbers.round2(number), two), "round2(\(number))")
    }
    #expect(same(Numbers.round(-2.5), -2.0))
}

@Test func numReadsTypedTextAsThePageDoes() {
    for (text, want) in numTextCases {
        #expect(same(Numbers.num(text), want), "num(\(String(reflecting: text)))")
    }
}

@Test func numKeepsOnlyAFiniteNumberNotBelowZero() {
    for (value, want) in numValueCases {
        #expect(same(Numbers.num(value), want), "num(\(String(describing: value)))")
    }
}
