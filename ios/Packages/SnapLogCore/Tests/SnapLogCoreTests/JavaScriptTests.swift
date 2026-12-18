import SnapLogCore
import Testing

// JavaScript's own behaviour that the ports lean on. Every expected value was read from Node 22
// (V8), so a row that fails here is a place the app would differ from the website.

/// 5e-324, the smallest Double above 0. Swift warns on a literal this small.
private let tiniest = Double.leastNonzeroMagnitude

/// `Number(text)`.
private let numberCases: [(text: String, number: Double)] = [
    ("", 0.0),
    (" ", 0.0),
    ("0", 0.0),
    ("-0", -0.0),
    ("+0", 0.0),
    ("12", 12.0),
    ("012", 12.0),
    (" 12 ", 12.0),
    ("12.5", 12.5),
    ("-12.5", -12.5),
    ("+12.5", 12.5),
    (".5", 0.5),
    ("-.5", -0.5),
    ("+.5", 0.5),
    ("5.", 5.0),
    ("5.e1", 50.0),
    (".e1", .nan),
    (".", .nan),
    ("+", .nan),
    ("-", .nan),
    ("1e3", 1000.0),
    ("1E3", 1000.0),
    ("1e+3", 1000.0),
    ("1e-3", 0.001),
    ("1e", .nan),
    ("1e+", .nan),
    ("e5", .nan),
    ("1.5e-7", 1.5e-7),
    ("0.1", 0.1),
    ("0.30000000000000004", 0.30000000000000004),
    ("1e21", 1e+21),
    ("1e400", .infinity),
    ("1e-400", 0.0),
    ("-1e400", -.infinity),
    ("123456789012345678901234567890", 1.2345678901234568e+29),
    ("9007199254740993", 9007199254740992.0),
    ("Infinity", .infinity),
    ("+Infinity", .infinity),
    ("-Infinity", -.infinity),
    ("infinity", .nan),
    ("INFINITY", .nan),
    ("Inf", .nan),
    ("NaN", .nan),
    ("0x10", 16.0),
    ("0X1f", 31.0),
    ("0x", .nan),
    ("-0x10", .nan),
    ("+0x10", .nan),
    ("0x1g", .nan),
    ("0b101", 5.0),
    ("0B2", .nan),
    ("0o17", 15.0),
    ("0O8", .nan),
    ("00x1", .nan),
    ("0x1fffffffffffff", 9007199254740991.0),
    ("0x20000000000001", 9007199254740992.0),
    ("0x20000000000003", 9007199254740996.0),
    ("0x" + String(repeating: "f", count: 300), .infinity),
    ("1_000", .nan),
    ("1,5", .nan),
    ("1 000", .nan),
    ("\u{661}", .nan),
    ("\u{A0}12\u{3000}", 12.0),
    ("\u{FEFF}7", 7.0),
    ("\u{180E}7", .nan),
    ("\u{9}\u{A}\u{B}\u{C}\u{D} 7 \u{2028}\u{2029}", 7.0),
    ("\u{2007}7", 7.0),
    ("\u{200B}7", .nan),
    ("12px", .nan),
    ("--1", .nan),
    ("0.000001", 0.000001),
    ("1.7976931348623157e308", 1.7976931348623157e+308),
    ("1.7976931348623159e308", .infinity),
    ("5e-324", tiniest),
    ("2e-324", 0.0),
]

/// `String(x)`.
private let stringCases: [(number: Double, text: String)] = [
    (0.0, "0"),
    (-0.0, "0"),
    (1.0, "1"),
    (-1.0, "-1"),
    (0.1, "0.1"),
    (0.30000000000000004, "0.30000000000000004"),
    (0.3333333333333333, "0.3333333333333333"),
    (123.456, "123.456"),
    (350.0, "350"),
    (484.0, "484"),
    (12.5, "12.5"),
    (1e+21, "1e+21"),
    (100000000000000000000.0, "100000000000000000000"),
    (123456789012345680000.0, "123456789012345680000"),
    (0.000001, "0.000001"),
    (1e-7, "1e-7"),
    (1.5e-7, "1.5e-7"),
    (0.000001234, "0.000001234"),
    (tiniest, "5e-324"),
    (1.7976931348623157e+308, "1.7976931348623157e+308"),
    (9007199254740992.0, "9007199254740992"),
    (9007199254740994.0, "9007199254740994"),
    (10000000000000000.0, "10000000000000000"),
    (12000000000000000.0, "12000000000000000"),
    (100.0, "100"),
    (4.35, "4.35"),
    (19999.79, "19999.79"),
    (-2.5e-8, "-2.5e-8"),
    (.nan, "NaN"),
    (.infinity, "Infinity"),
    (-.infinity, "-Infinity"),
    (0.7999999999999999, "0.7999999999999999"),
    (1e+301, "1e+301"),
    (999999999999999900000.0, "999999999999999900000"),
    (tiniest * 100, "4.94e-322"),
]

/// `Math.round(x)`.
private let roundCases: [(number: Double, rounded: Double)] = [
    (0.0, 0.0),
    (-0.0, -0.0),
    (0.5, 1.0),
    (-0.5, -0.0),
    (1.5, 2.0),
    (-1.5, -1.0),
    (2.5, 3.0),
    (-2.5, -2.0),
    (0.49999999999999994, 0.0),
    (-0.49999999999999994, -0.0),
    (0.3, 0.0),
    (-0.3, -0.0),
    (4503599627370495.5, 4503599627370496.0),
    (4503599627370497.0, 4503599627370497.0),
    (1e+300, 1e+300),
    (-1e+300, -1e+300),
    (.nan, .nan),
    (.infinity, .infinity),
    (-.infinity, -.infinity),
    (2.4999999999999996, 2.0),
    (-7.5, -7.0),
    (35024.6, 35025.0),
]

/// `text.trim()`.
private let trimCases: [(text: String, trimmed: String)] = [
    ("", ""),
    ("   ", ""),
    ("\u{A0} a b \u{3000}", "a b"),
    ("\u{180E}x\u{180E}", "\u{180E}x\u{180E}"),
    ("\u{200B}x\u{200B}", "\u{200B}x\u{200B}"),
    ("\u{9}\u{A}\u{B}\u{C}\u{D}\u{2028}\u{2029}\u{FEFF}x\u{1680}\u{2000}\u{200A}\u{202F}\u{205F}", "x"),
    ("x\u{301} ", "x\u{301}"),
]

/// Two numbers are the same when they are bit for bit, or both NaN; so -0 is not 0.
func same(_ a: Double, _ b: Double) -> Bool {
    a.bitPattern == b.bitPattern || (a.isNaN && b.isNaN)
}

@Test func numberReadsTextAsJavaScriptDoes() {
    for (text, want) in numberCases {
        let got = JS.number(text)
        #expect(same(got, want), "Number(\(String(reflecting: text))) is \(want), not \(got)")
    }
}

@Test func stringWritesANumberAsJavaScriptDoes() {
    for (number, want) in stringCases {
        #expect(JS.string(number) == want, "String(\(number))")
    }
}

@Test func roundTakesAHalfTowardPlusInfinity() {
    for (number, want) in roundCases {
        let got = JS.round(number)
        #expect(same(got, want), "Math.round(\(number)) is \(want), not \(got)")
    }
}

@Test func trimRemovesJavaScriptsWhiteSpaceOnly() {
    for (text, want) in trimCases {
        #expect(JS.trim(text) == want, "\(String(reflecting: text)).trim()")
    }
}
