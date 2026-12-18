@testable import SnapLogCore
import Testing

// What a code the camera reads holds (issue #100), and what a typed number gives. The rows are
// test/scan-codes.test.js's, test by test in its order, with its loops ported as loops. The tests
// after the marked line are not in the JavaScript tests: their expected values were read from Node 22
// running public/app.js's own functions, cut out of the page as the JavaScript test does.
// GS1.swift is tested here too.

// GS1's own example GTIN (it appears throughout the Digital Link standard) and a real UPC-A.
private let gtin = "09506000134352"
private let upcA = "036000291452"
private let ean8 = "96385074"
private let gs = "\u{1D}"
/// What each read of `gtin` gives.
private let product = ScanCodes.Reading.code("9506000134352")
private let link = ScanCodes.Reading.noProduct(.link)
private let text = ScanCodes.Reading.noProduct(.text)

/// The digits given with their GS1 check digit added.
private func withCheck(_ digits: String) -> String {
    let padded = String(repeating: "0", count: max(0, 13 - digits.count)) + digits
    var sum = 0
    for (i, c) in padded.prefix(13).enumerated() { sum += c.wholeNumberValue! * (i % 2 == 0 ? 3 : 1) }
    return digits + String((10 - sum % 10) % 10)
}

private func read(_ format: String?, _ value: String?) -> ScanCodes.Reading? {
    ScanCodes.readScannedCode(format, value)
}

private func element(_ s: String) -> String? { GS1.gtinFromElementString(s) }

/// `[format, text, readScannedCode(format, text)]`; nil text stands for null, undefined and 42.
private let groceryCases: [(format: String, text: String?, reading: ScanCodes.Reading?)] = [
    ("upc_a", upcA, .retail(upcA)),
    ("ean_13", "0\(upcA)", .retail("0\(upcA)")), // the vendored reader's UPC-A
    ("ean_8", ean8, .retail(ean8)),
    ("upc_e", "04252614", .retail("042100005264")), // a UPC-E as its UPC-A
    // As before #100 the page does not check the check digit; the server does.
    ("ean_13", "4006381333932", .retail("4006381333932")),
    ("upc_a", "12345", nil),
    ("upc_a", "123456789012345", nil),
    ("upc_a", "03600029145a", nil),
    ("upc_a", " 036000291452", nil),
    ("upc_a", "", nil),
    ("upc_a", nil, nil),
]

@Test func theFourGroceryBarcodesAreReadExactlyAsBefore() {
    for (format, value, want) in groceryCases {
        #expect(read(format, value) == want, "\(format) \(String(reflecting: value))")
    }
}

/// `[address, the code read from it]`, from a QR Code and a Data Matrix alike.
private let digitalLinkCases: [(address: String, code: String)] = [
    ("https://example.com/01/\(gtin)", "9506000134352"),
    ("https://example.com/01/\(gtin)/10/ABC?17=261231", "9506000134352"),
    ("https://brand.example.com/some-extra/pathinfo/01/\(gtin)", "9506000134352"),
    ("https://id.gs1.org/01/\(gtin)/22/2A/10/ABC123/21/12345", "9506000134352"),
    ("https://id.gs1.org/01/\(gtin)/235/XYZ", "9506000134352"),
    ("https://id.gs1.org/01/\(gtin)/", "9506000134352"),
    ("http://example.com/01/\(gtin)", "9506000134352"),
    ("HTTPS://EXAMPLE.COM/01/\(gtin)", "9506000134352"),
    ("HtTpS://Example.Com/01/\(gtin)?linkType=all#top", "9506000134352"),
    ("https://example.com/%30%31/%30%39%35%30%36%30%30%30%31%33%34%33%35%32", "9506000134352"),
    ("https://example.com/01/\(gtin)/10/01", "9506000134352"),
    // The older 8, 12 and 13 digit forms of the GTIN in the path.
    ("https://example.com/01/\(upcA)", "0\(upcA)"),
    ("https://example.com/01/0\(upcA)", "0\(upcA)"),
    ("https://example.com/01/00\(upcA)", "0\(upcA)"),
    ("https://example.com/01/\(ean8)", ean8),
    ("https://example.com/01/000000\(ean8)", ean8),
    ("https://example.com/01/4006381333931", "4006381333931"),
]

@Test func aDigitalLinkAddressGivesItsGtinInTheFormTheLookupTakes() {
    for (address, code) in digitalLinkCases {
        for format in ["qr_code", "data_matrix"] {
            #expect(read(format, address) == .code(code), "\(format) \(address)")
        }
        // What is sent is what the server takes: 8 to 13 digits. (The JavaScript test also checks the
        // server's `normalizeBarcode`, which is not ported.)
        #expect((8...13).contains(code.utf16.count) && code.utf16.allSatisfy { $0 >= 0x30 && $0 <= 0x39 })
    }
}

/// Addresses that are web links, not a GTIN where Digital Link puts one.
private let linkCases: [String] = [
    "https://www.example.com/meals/menu?ref=pack",
    "https://example.com/?01=\(gtin)", // in the query string
    "https://example.com/x?y=1#01/\(gtin)", // in the fragment
    "https://example.com/1201/\(gtin)", // 01 inside a longer segment
    "https://example.com/01/\(gtin)2", // a longer number
    "https://example.com/01/0\(gtin)",
    "https://example.com/01/\(gtin.prefix(13))3", // the wrong check digit
    "https://example.com/01/950600013435", // 12 digits, wrong check digit
    "https://example.com/01/\(gtin)/99/ABC", // 99 is not a key qualifier
    "https://example.com/01/\(gtin)/10", // a qualifier with no value
    "https://example.com/01/0950600013435\u{662}", // an Arabic-Indic digit
    "https://example.com/01/０９５０６０００１３４３５２", // full-width digits
    "https://example.com/01/%E0%A4%A", // broken percent-encoding
    "https://example.com/gtin/\(gtin)", // the convenience alpha, removed in Digital Link 1.3.0
    "https://id.gs1.org/AREnMlcO_mB8", // a compressed address: not decoded
    "https://ex ample.com/01/\(gtin)", // not an address the URL parser takes
    "https://",
    "WWW.EXAMPLE.COM/01/" + gtin, // no scheme, so not Digital Link
    "http://exämple.com/",
]

@Test func anAddressThatDoesNotHoldAGtinWhereDigitalLinkPutsOneIsAWebLink() {
    // GTINs have 8, 12, 13 or 14 digits: a number of another length is none, even with a good check digit.
    let links = linkCases + ["123456", "12345678", "123456789", "1234567890"].map { "https://example.com/01/\(withCheck($0))" }
    for address in links {
        #expect(read("qr_code", address) == link, "\(address)")
    }
    #expect(GS1.gtinFromDigitalLink("https://example.com/?01=\(gtin)") == nil)
}

/// GS1 element strings that hold `gtin`, in each form a reader may pass one on.
private let elementStrings: [String] = [
    "01\(gtin)",
    "01\(gtin)17261231",
    "01\(gtin)1726123110ABC",
    "01\(gtin)10ABC\(gs)17261231",
    "10ABC\(gs)01\(gtin)", // a variable-length string first
    "17261231" + "01" + gtin, // a fixed-length string first
    "3103001234" + "01" + gtin, // a four-digit AI of fixed length first
    "01\(gtin)\(gs)17261231", // a GS after a fixed-length string
    "]d201\(gtin)17261231", // with a symbology identifier
    "]Q301\(gtin)",
    "]e001\(gtin)",
    "\(gs)01\(gtin)", // the first FNC1 passed on as a GS
    "(01)\(gtin)",
    "(01)\(gtin)(17)261231(10)ABC",
    "(10)ABC(01)\(gtin)",
]

@Test func aGs1ElementStringGivesItsGtinInEachFormAReaderMayPassItOn() {
    for s in elementStrings {
        #expect(element(s) == gtin, "\(String(reflecting: s))")
        for format in ["data_matrix", "databar", "databar_omni", "databar_expanded", "databar_limited"] {
            #expect(read(format, s) == product, "\(format) \(String(reflecting: s))")
        }
        // A QR Code's only when it says it is GS1: the identifier ]Q3, a GS first, or parentheses.
        let saysGs1 = s.utf16.starts(with: "]Q3".utf16) || s.utf16.first == 0x1D || s.utf16.first == 0x28
        for format in ["qr_code", "micro_qr_code"] {
            #expect(read(format, s) == (saysGs1 ? product : text), "\(format) \(String(reflecting: s))")
        }
    }
    // As DataBar carries a UPC-A: (01) and the 12 digits with two zeros in front.
    #expect(read("databar_omni", "0100\(upcA)") == .code("0\(upcA)"))
}

@Test func bareDigitsInAQrCodeAreNotTakenForGs1AsTheyAreInADataMatrix() {
    for s in ["01\(gtin)", "01\(gtin)17261231", "01\(gtin)1726123110ABC", "0100\(upcA)"] {
        #expect(read("qr_code", s) == text, "\(s)")
        #expect(read("micro_qr_code", s) == text, "\(s)")
        if case .code = read("data_matrix", s) {} else { Issue.record("data_matrix \(s) gave no code") }
    }
    for s in ["]Q301\(gtin)", "\(gs)01\(gtin)", "(01)\(gtin)", "(01)\(gtin)(17)261231"] {
        #expect(read("qr_code", s) == product, "\(String(reflecting: s))")
    }
    // Another code's identifier does not make a QR Code's text GS1, nor does a space or a letter first.
    for s in ["]d201\(gtin)", "]e001\(gtin)", " 01\(gtin)", "x01\(gtin)"] {
        #expect(read("qr_code", s) == text, "\(String(reflecting: s))")
    }
    // A Digital Link address is read from a QR Code as before.
    #expect(read("qr_code", "https://example.com/01/\(gtin)") == product)
}

/// Element strings that break GS1's rules, or hold no GTIN.
private let badElementStrings: [String] = [
    "01\(gtin.prefix(13))", // too short
    "01\(gtin.prefix(13))A",
    "01\(gtin.prefix(13))3", // the wrong check digit
    "01\(gtin)01\(gtin)", // two GTINs
    "(01)\(gtin)(01)\(gtin)",
    "(01)\(gtin)2",
    "(01) \(gtin)",
    "(1)\(gtin)",
    "(01\(gtin)",
    "(\(gtin)", // no AI
    "(10)A(\(gtin)",
    "17261231", // no GTIN
    "8110106141416543213500110000310123196000", // a US coupon (DataBar Expanded)
    "10ABC", // a variable-length string to the end
    "1726123", // cut short
    "Thanks for choosing us! Heat 2 min.",
    "#ABC-123456-1-123_1234-12#ABC#12345678", // the shape of the code on the package a user tried
    "0123",
    "",
]

@Test func anElementStringThatBreaksGs1sRulesOrHoldsNoGtinGivesNone() {
    for s in badElementStrings {
        #expect(element(s) == nil || ScanCodes.gtinOutcome(element(s)!) == nil, "\(String(reflecting: s))")
        let got = read("data_matrix", s)
        #expect(got == nil || got == text, "\(String(reflecting: s)) gave \(String(describing: got))")
    }
    #expect(read("qr_code", "Thanks for choosing us! Heat 2 min.") == text)
    #expect(read("qr_code", "#ABC-123456-1-123_1234-12#ABC#12345678") == text)
    #expect(read("databar_expanded", "8110106141416543213500110000310123196000") == text)
}

// GS1 General Specifications 26.0, table 7-6: the AIs whose data has a predefined length, so no
// separator follows them. These are the ones GS1 ties to a GTIN; the 31nn to 36nn AIs are each family
// below with a last digit of 0 to 5.
private let predefined: [(ai: String, length: Int)] = {
    var list: [(ai: String, length: Int)] = [("01", 14), ("11", 6), ("13", 6), ("15", 6), ("16", 6), ("17", 6), ("20", 2)]
    for family in [
        "310", "311", "312", "313", "314", "315", "316", "320", "321", "322", "323", "324", "325", "326", "327", "328", "329",
        "330", "331", "332", "333", "334", "335", "336", "337", "340", "341", "342", "343", "344", "345", "346", "347", "348",
        "349", "350", "351", "352", "353", "354", "355", "356", "357", "360", "361", "362", "363", "364", "365", "366", "367",
        "368", "369",
    ] {
        for d in 0...5 { list.append(("\(family)\(d)", 6)) }
    }
    return list
}()

@Test func eachAiOfPredefinedLengthTakesExactlyItsLengthInDigits() {
    let other = "01\(withCheck("0003600029145"))" // a second GTIN, for the 01 row only
    for (ai, length) in predefined {
        let data = String((ai == "01" ? withCheck("0003600029145") : "261231987654321").prefix(length))
        let right = ai + data
        if ai == "01" {
            #expect(element(right) == data)
            #expect(element("\(right)17261231") == data)
        } else {
            #expect(element("\(right)01\(gtin)") == gtin, "\(ai) first")
            #expect(element("01\(gtin)\(right)") == gtin, "\(ai) last")
            #expect(element("01\(gtin)\(right)10A") == gtin, "\(ai) between")
        }
        // One digit short, one too many, or a letter in it, and the string breaks GS1's rules.
        for wrong in ["\(ai)\(data.dropFirst())", "\(ai)\(data)1", "\(ai)\(data.dropFirst())A"] {
            let s = ai == "01" ? "\(wrong)17261231" : "\(wrong)01\(gtin)"
            #expect(element(s) == nil, "\(s), \(ai) takes \(length)")
        }
        if ai != "01" { #expect(element("01\(gtin)\(ai)\(data)\(other)") == nil, "two GTINs") }
    }
    // The rest of table 7-6 is never beside a GTIN: a shipment's SSCC, a carton's contents, places.
    for s in ["00\(withCheck("00950600013435000"))01\(gtin)", "01\(gtin)02\(gtin)", "01\(gtin)12261231", "01\(gtin)410\(withCheck("950600013435"))"] {
        #expect(element(s) == nil, "\(s)")
    }
}

/// `[AI, the most characters, one character it may hold, one it may not]`
private let variableAis: [(ai: String, most: Int, ok: String, bad: String)] = [
    ("10", 20, "A", " "), ("21", 20, "z", "#"), ("22", 20, "_", "€"), ("235", 28, "?", "~"), ("30", 8, "7", "A"),
    ("240", 30, "%", "@"), ("3922", 15, "5", "."), ("7002", 30, "'", "$"),
]

/// `[an element made of parts, whether it is taken]`
private let partsCases: [(element: String, ok: Bool)] = [
    ("422840", true), ("4228401", false), ("42284", false), // country of origin: 3 digits
    ("423840", true), ("423840276", true), ("423" + String(repeating: "840", count: 5), true), ("4238402", false),
    ("423" + String(repeating: "840", count: 6), false),
    ("800826123112", true), ("80082612311230", true), ("8008261231123059", true), // date, hour, [minutes], [seconds]
    ("80082612311", false), ("800826123112305", false), ("80082612311230599", false),
]

@Test func anAiWhoseLengthVariesTakes1ToItsMostCharactersFromItsOwnSetEndedByAGsOrTheEnd() {
    for (ai, most, ok, bad) in variableAis {
        for value in [ok, String(repeating: ok, count: most)] {
            #expect(element("01\(gtin)\(ai)\(value)") == gtin, "\(ai) \(value.count)")
            #expect(element("\(ai)\(value)\(gs)01\(gtin)") == gtin, "\(ai) \(value.count) then a GS")
            #expect(element("(\(ai))\(value)(01)\(gtin)") == gtin)
        }
        for value in ["", String(repeating: ok, count: most + 1), "\(ok)\(bad)", "\(ok)\t", "\(ok)\n"] {
            #expect(element("01\(gtin)\(ai)\(value)") == nil, "\(ai) \(String(reflecting: value))")
            #expect(element("(01)\(gtin)(\(ai))\(value)") == nil, "(\(ai)) \(String(reflecting: value))")
        }
        // Without a GS, the AI's data runs to the end, so a GTIN after it is not found.
        #expect(element("\(ai)\(ok)01\(gtin)") == nil)
    }
    // Every character of GS1's set 82 is taken in a batch number; a few beside it are not.
    let set82 = Array("!\"%&'()*+,-./0123456789:;<=>?ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz")
    #expect(set82.count == 82)
    for at in stride(from: 0, to: set82.count, by: 20) {
        let batch = String(set82[at..<min(at + 20, set82.count)])
        #expect(element("01\(gtin)10\(batch)") == gtin, "\(batch)")
    }
    for c in [" ", "#", "$", "@", "[", "\\", "]", "^", "`", "{", "|", "}", "~", "é", gs + gs] {
        #expect(element("01\(gtin)10A\(c)") == nil, "\(String(reflecting: c))")
    }
    // An AI made of parts takes each part at its length; only the parts GS1 marks optional may be
    // left off, and only from the end.
    for (part, ok) in partsCases {
        #expect(element("01\(gtin)\(part)") == (ok ? gtin : nil), "\(part)")
    }
}

/// Strings with an AI GS1 does not define, or one GS1 does not tie to a GTIN.
private let notGs1Cases: [String] = [
    "01\(gtin)99hello world", // the review's example
    "01\(gtin)99hello", // 99 is a company's own data, which GS1 does not tie to a GTIN
    "01\(gtin)90ABC",
    "01\(gtin)91ABC",
    "01\(gtin)400ORDER1", // a customer's order number
    "01\(gtin)37" + "12", // a count of trade items, which goes with a carton's contents (02)
    "01\(gtin)8110106141416543213500110000310123196000", // a coupon
    "01\(gtin)14261231", // 14 is no AI
    "01\(gtin)04" + String(repeating: "1", count: 16), // nor is 04
    "01\(gtin)26ABC",
    "01\(gtin)5012",
    "01\(gtin)8899",
    "01\(gtin)1726123117261231", // the same AI twice
    "01\(gtin)10A\(gs)10B",
    "01\(gtin)\(gs)\(gs)17261231",
    "(01)\(gtin)(99)hello",
    "(01)\(gtin)(14)261231",
    "(01)\(gtin)(17)261231(17)261231",
    "(01)\(gtin)()17",
    "(01)\(gtin)(17261231",
    "(01)\(gtin)(1)7261231",
]

@Test func aStringWithAnAiGs1DoesNotDefineOrOneGs1DoesNotTieToAGtinIsNotGs1() {
    for s in notGs1Cases {
        #expect(element(s) == nil, "\(String(reflecting: s))")
        for format in ["qr_code", "micro_qr_code", "data_matrix", "databar_expanded"] {
            #expect(read(format, s) == text, "\(format) \(String(reflecting: s))")
        }
    }
    // Only the symbology identifiers of GS1 Data Matrix, GS1 QR Code and GS1 DataBar are taken.
    for id in ["]d2", "]Q3", "]e0"] { #expect(element("\(id)01\(gtin)") == gtin, "\(id)") }
    for id in ["]d1", "]Q1", "]Q5", "]C1", "]e1", "]J1", "]xx", "]", "]]]"] {
        #expect(element("\(id)01\(gtin)") == nil, "\(id)")
        #expect(read("data_matrix", "\(id)01\(gtin)") == text, "\(id)")
    }
}

@Test func aGtinOfAllZerosIsNoProductsNumber() {
    for (format, value) in [
        ("data_matrix", "0100000000000000"),
        ("qr_code", "0100000000000000"),
        ("databar_omni", "0100000000000000"),
        ("qr_code", "(01)00000000000000"),
        ("qr_code", "https://example.com/01/00000000000000"),
        ("qr_code", "https://example.com/01/00000000"),
    ] {
        #expect(read(format, value) == text, "\(format) \(value)")
    }
    // The smallest real numbers still go: a GTIN-8 with zeros in front of it.
    #expect(read("data_matrix", "01\(withCheck("0000000000001"))") == .code(withCheck("0000001")))
}

private let otherGtin = withCheck("0003600029145")

/// Addresses with a second GTIN, qualifiers out of order, or a bad qualifier: web links.
private let badQualifierCases: [String] = [
    "https://example.com/01/\(gtin)/01/\(otherGtin)", // the review's example: two GTINs
    "https://example.com/01/\(otherGtin)/01/\(gtin)",
    "https://example.com/01/x/01/\(gtin)", // an 01 in the brand's own path
    "https://example.com/shop/01/more/01/\(gtin)/10/ABC",
    // URI Syntax 1.7.0, 4.5: 22, then 10, then 21, each at most once, or 235 alone.
    "https://example.com/01/\(gtin)/10/A/22/B",
    "https://example.com/01/\(gtin)/21/A/10/B",
    "https://example.com/01/\(gtin)/21/A/22/B",
    "https://example.com/01/\(gtin)/22/A/22/B",
    "https://example.com/01/\(gtin)/10/A/10/B",
    "https://example.com/01/\(gtin)/21/A/21/B",
    "https://example.com/01/\(gtin)/235/A/21/B",
    "https://example.com/01/\(gtin)/21/B/235/A",
    "https://example.com/01/\(gtin)/22/A/235/B",
    "https://example.com/01/\(gtin)/235/A/235/B",
    // A qualifier's value must be one GS1 allows: 1 to 20 characters (235: 28) of set 82.
    "https://example.com/01/\(gtin)/10/\(String(repeating: "A", count: 21))",
    "https://example.com/01/\(gtin)/235/\(String(repeating: "A", count: 29))",
    "https://example.com/01/\(gtin)/10/AB%20C",
    "https://example.com/01/\(gtin)/21/A%23B",
    "https://example.com/01/\(gtin)/22/%E2%82%AC",
    "https://example.com/01/\(gtin)/10//21/A", // an empty value
]

/// Addresses whose qualifiers are in order and allowed.
private let goodQualifierCases: [(address: String, code: String)] = [
    ("https://example.com/01/\(gtin)/22/A/21/B", "9506000134352"),
    ("https://example.com/01/\(gtin)/10/A/21/B", "9506000134352"),
    ("https://example.com/01/\(gtin)/22/A", "9506000134352"),
    ("https://example.com/01/\(gtin)/21/B", "9506000134352"),
    ("https://example.com/01/\(gtin)/10/\(String(repeating: "A", count: 20))", "9506000134352"),
    ("https://example.com/01/\(gtin)/235/\(String(repeating: "A", count: 28))", "9506000134352"),
    ("https://example.com/01/\(gtin)/10/A%2FB%3F", "9506000134352"), // "/" and "?" are in set 82
    ("https://example.com/01/\(gtin)/10/22", "9506000134352"), // a batch that looks like a qualifier
    ("https://example.com/x/01/\(gtin)", "9506000134352"),
]

@Test func aDigitalLinkAddressWithASecondGtinItsQualifiersOutOfOrderOrABadQualifierIsAWebLink() {
    for address in badQualifierCases {
        #expect(GS1.gtinFromDigitalLink(address) == nil, "\(address)")
        #expect(read("qr_code", address) == link, "\(address)")
    }
    for (address, code) in goodQualifierCases {
        #expect(read("qr_code", address) == .code(code), "\(address)")
    }
}

@Test func textTheUrlParserWouldChangeBeforeReadingIsNotTakenForAnAddress() {
    // The JavaScript test also shows that the browser's URL parser alone would take each of these as
    // /01/<GTIN>, dropping or turning the odd character. The app has no such parser to show it with.
    for address in [
        "https://example.com/01/0950600\t0134352",
        "https://example.com/01/0950600\n0134352",
        "https://example.com/01/0950600\r0134352",
        "https://example.com/0\t1/\(gtin)",
        "https://example.com/01/\(gtin)\n",
        "https://example.com/01/\(gtin) ",
        "https://example.com/01/\(gtin)\u{0}",
        "https://example.com/01/\(gtin)\u{1F}",
        "https://example.com\\01\\\(gtin)",
        "https://example.com/01\\\(gtin)",
    ] {
        #expect(GS1.gtinFromDigitalLink(address) == nil, "\(String(reflecting: address))")
        #expect(read("qr_code", address) == link, "\(String(reflecting: address))")
    }
}

@Test func aCasesOrPacksNumberAndAWeighedItemsNumberAreSaidToBeSuchNeverLookedUp() {
    let caseGtin = withCheck("1003600029145") // indicator 1
    let weighed = withCheck("9950600013435") // indicator 9
    #expect(read("qr_code", "https://example.com/01/\(caseGtin)") == .noProduct(.case))
    #expect(read("data_matrix", "01\(caseGtin)") == .noProduct(.case))
    #expect(read("databar_omni", "01\(withCheck("8003600029145"))") == .noProduct(.case))
    #expect(read("databar_expanded", "01\(weighed)3103001234") == .noProduct(.weighed))
    // An ITF-14 is a case's barcode, whatever its first digit; any other ITF is passed over.
    #expect(read("itf", "15400141288763") == .noProduct(.case))
    #expect(read("itf", withCheck("0003600029145")) == .noProduct(.case), "first digit 0: still on a case")
    #expect(read("itf_14", "15400141288763") == .noProduct(.case))
    #expect(read("itf", "15400141288764") == nil, "wrong check digit")
    #expect(read("itf", "123456") == nil, "not 14 digits")
    #expect(read("itf", "1540014128876A") == nil)
}

@Test func otherFormatsEmptyAndHostileValuesArePassedOverOrToldApartWithoutBeingRead() {
    for format in ["code_128", "pdf417", "aztec", "unknown", "", nil, "__proto__", "constructor"] {
        #expect(read(format, "https://example.com/01/\(gtin)") == nil, "\(String(describing: format))")
    }
    // nil stands for null, undefined, 1, {} and [].
    for value in ["", nil] { #expect(read("qr_code", value) == nil, "\(String(describing: value))") }
    // Very long text is not read at all, however it starts.
    #expect(read("qr_code", "https://example.com/01/\(gtin)?x=\(String(repeating: "a", count: 5000))") == text)
    #expect(read("data_matrix", "01\(gtin)\(String(repeating: "9", count: 4000))") == text)
    // Inputs that would make a backtracking pattern slow are read quickly. The JavaScript test allows
    // 200 ms; this is a debug build on a shared runner, so it allows more.
    let elapsed = ContinuousClock().measure {
        for s in [
            "https://example.com/" + String(repeating: "01/", count: 600),
            String(repeating: "(", count: 2000),
            String(repeating: "(01)", count: 500),
            "10" + String(repeating: "A", count: 2000),
            String(repeating: "01", count: 1000),
            "https://example.com/" + String(repeating: "%", count: 1900),
            "]" + String(repeating: "]", count: 2000),
        ] { _ = read("qr_code", s) }
    }
    #expect(elapsed < .seconds(1), "linear in the length")
    // Text that is not ASCII is told apart, never read as a GTIN.
    #expect(read("qr_code", "０１０９５０６０００１３４３５２") == text)
    #expect(read("qr_code", "https://例え.jp/01/" + gtin) == product, "the host does not matter")
    #expect(read("qr_code", "😀") == text)
}

@Test func whateverACodeHoldsOnlyDigitsOfALengthTheServerTakesAreEverReturned() {
    for s in [
        "https://example.com/01/\(gtin)", "01\(gtin)", "(01)\(gtin)", "https://example.com/01/\(ean8)",
        "https://evil.example/01/09506000134352/10/<script>", "01\(gtin)10<img/src=x>",
    ] {
        guard case .code(let code) = read("data_matrix", s) else {
            Issue.record("\(s) gave no code")
            continue
        }
        #expect((8...13).contains(code.utf16.count) && code.utf16.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }, "\(s) gave \(code)")
    }
}

/// `[kind, noProductNote(kind)]`. The page's "finish" screen gets the same line as "compose" (the
/// function takes no second argument). Its row for a kind it does not know, the line for "text", has
/// no counterpart: `Kind` holds only the four kinds `readScannedCode` gives.
private let noteCases: [(kind: ScanCodes.Kind, note: String)] = [
    (.link, "That code is a web link, not a product barcode. Look for a barcode with numbers under it, or photograph its Nutrition Facts label."),
    (.text, "That code holds no product number. Look for a barcode with numbers under it, or photograph its Nutrition Facts label."),
    (.case, "That barcode is for a case or a pack of several, not one item. Scan the barcode on one item instead."),
    (.weighed, "That code is for food sold by weight, which no food database knows. Look for a barcode with numbers under it, or photograph its Nutrition Facts label."),
]

@Test func whatThePersonIsToldForACodeWithNoProductNumber() {
    for (kind, want) in noteCases {
        #expect(ScanCodes.noProductNote(kind) == want, "\(kind)")
    }
}

@Test func theReaderIsAskedForTheGroceryBarcodesFirstAndTheNewCodesBesideThem() {
    #expect(ScanCodes.barcodeFormats == ["ean_13", "ean_8", "upc_a", "upc_e"])
    for f in ["qr_code", "micro_qr_code", "data_matrix", "itf", "databar"] {
        #expect(ScanCodes.moreFormats.contains(f), "\(f)")
    }
    // A Micro QR Code is read as a QR Code is.
    #expect(read("micro_qr_code", "(01)\(gtin)") == product)
    #expect(read("micro_qr_code", "https://example.com/01/\(gtin)") == product)
    #expect(read("micro_qr_code", "LOT 12") == text)
}

// ---- not in the JavaScript tests

/// `[format, text, readScannedCode(format, text)]`, read from Node 22.
private let moreReadings: [(format: String, text: String, reading: ScanCodes.Reading?)] = [
    // The grocery barcodes: ASCII digits only, nothing after them, and the format's name as written.
    ("upc_a", "036000291452\n", nil),
    ("upc_a", "\u{660}\u{663}\u{666}\u{660}\u{660}\u{660}\u{662}\u{669}\u{661}\u{664}\u{665}\u{662}", nil),
    ("ean_13", "\u{FF10}\u{FF13}\u{FF16}\u{FF10}\u{FF10}\u{FF10}\u{FF12}\u{FF19}\u{FF11}\u{FF14}\u{FF15}\u{FF12}", nil),
    ("UPC_A", "036000291452", nil),
    ("upc_a ", "036000291452", nil),
    ("ean_8", "123456", .retail("123456")),
    ("upc_a", "12345678901234", .retail("12345678901234")),
    ("upc_e", "123456", .retail("123456")),
    ("upc_e", "0425261", .retail("0425261")),
    ("upc_e", "042526140", .retail("042526140")),
    ("upc_e", "14252614", .retail("142100005264")),
    ("upc_e", "24252614", .retail("24252614")),
    ("upc_e", "01234507", .retail("012000003457")),
    ("upc_e", "01234517", .retail("012100003457")),
    ("upc_e", "01234527", .retail("012200003457")),
    ("upc_e", "01234537", .retail("012300000457")),
    ("upc_e", "01234547", .retail("012340000057")),
    ("upc_e", "01234557", .retail("012345000057")),
    ("upc_e", "01234567", .retail("012345000067")),
    ("upc_e", "01234577", .retail("012345000077")),
    ("upc_e", "01234587", .retail("012345000087")),
    ("upc_e", "01234597", .retail("012345000097")),
    // Any format whose name starts "databar" is read as DataBar.
    ("databarx", "01\(gtin)", .code("9506000134352")),
    ("databar_limited", "01\(gtin)", .code("9506000134352")),
    ("DATA_MATRIX", "01\(gtin)", nil),
    ("itf_14", "1540014128876", nil),
    ("itf", "", nil),
    // A link is "http://", "https://" or "www." in any case at the start, and nothing else.
    ("qr_code", "https:/example.com/01/\(gtin)", .noProduct(.text)),
    ("qr_code", "Www.example.com", .noProduct(.link)),
    ("qr_code", "www", .noProduct(.text)),
    ("qr_code", "HTTP://EXAMPLE.COM", .noProduct(.link)),
    ("qr_code", "ftp://example.com/01/\(gtin)", .noProduct(.text)),
    // The path as the URL parser leaves it: dot segments resolved, an empty segment kept.
    ("qr_code", "https://e.com/x/../01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com/01/%2e/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com/01/%2E%2e/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com/01/../01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com/01/\(gtin)/10/./A", .code("9506000134352")),
    ("qr_code", "https://e.com//01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com/01//\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)//", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)/10/ABC/", .code("9506000134352")),
    // The authority: extra slashes, a user name, the port, and hosts the parser refuses.
    ("qr_code", "https:////e.com/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https:///01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://user:pass@e.com/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://a@/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e.com:65535/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e.com:65536/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e.com:8a/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://[::1]:80/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://[::ffff:1.2.3.256]/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://1.2.3.256/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://08/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://0xg/01/\(gtin)", .code("9506000134352")),
    ("qr_code", "https://e^x.com/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e%25x.com/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e\u{7F}x.com/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://ex%E4mple.com/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://exa%41mple.com/01/\(gtin)", .code("9506000134352")),
    // Every segment is percent-decoded, the brand's own too; one that cannot be makes no GTIN.
    ("qr_code", "https://e.com/%/01/\(gtin)", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)?01=x#01/y", .code("9506000134352")),
    ("qr_code", "https://e.com/01/0950600013435%32", .code("9506000134352")),
    ("qr_code", "https://e.com/01/\(gtin)/10/%C3%A9", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)/10/%C0%B0", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)/10/A%3b", .code("9506000134352")),
    // Swift's == takes the Greek question mark for ";" and the Kelvin sign for "K"; the page does not.
    ("qr_code", "https://e.com/01/\(gtin)/10/\u{37E}", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)/10/%CD%BE", .noProduct(.link)),
    ("qr_code", "https://e.com/01/\(gtin)/10/\u{212A}", .noProduct(.link)),
    ("data_matrix", "01\(gtin)10A;", .code("9506000134352")),
    ("data_matrix", "01\(gtin)10A\u{37E}", .noProduct(.text)),
    ("data_matrix", "01\(gtin)10\u{212A}", .noProduct(.text)),
    ("data_matrix", "01\(gtin)10e\u{301}", .noProduct(.text)),
    // UTF-16 units, as JavaScript counts and cuts: an emoji is two.
    ("data_matrix", "01\(gtin)10A\u{1F600}", .noProduct(.text)),
    ("data_matrix", "\u{1F600}01\(gtin)", .noProduct(.text)),
    // A GS at the end, a second one at the start, and an identifier with nothing after it.
    ("data_matrix", "01\(gtin)\u{1D}", .code("9506000134352")),
    ("data_matrix", "\u{1D}\u{1D}01\(gtin)", .noProduct(.text)),
    ("data_matrix", "]d2\u{1D}01\(gtin)", .code("9506000134352")),
    ("data_matrix", "]d2", .noProduct(.text)),
    ("data_matrix", "(01)\(gtin)(", .noProduct(.text)),
    ("data_matrix", "(01)\(gtin))", .noProduct(.text)),
    ("data_matrix", "()", .noProduct(.text)),
    ("qr_code", "(", .noProduct(.text)),
    // A single item's number goes as 8 digits for an EAN-8, else 13.
    ("data_matrix", "0100000000012348", .code("00012348")),
    ("data_matrix", "0100036000291452", .code("0036000291452")),
    ("data_matrix", "0104006381333931", .code("4006381333931")),
]

@Test func moreReadingsAsTheWebsiteGivesThem() {
    for (format, value, want) in moreReadings {
        #expect(read(format, value) == want, "\(format) \(String(reflecting: value))")
    }
}

@Test func theLimitOnACodesTextCountsUtf16Units() {
    #expect(ScanCodes.codeTextMax == 2048)
    let query = "https://example.com/01/\(gtin)?x=" // 40 units
    #expect(read("qr_code", query + String(repeating: "a", count: 2008)) == product, "2048 units")
    #expect(read("qr_code", query + String(repeating: "a", count: 2009)) == text, "2049 units")
    // An emoji is two units: 1005 of them after these 38 units make 2048, and 1006 make 2050.
    let fragment = "https://example.com/01/\(gtin)#"
    #expect(read("qr_code", fragment + String(repeating: "😀", count: 1005)) == product, "2048 units")
    #expect(read("qr_code", fragment + String(repeating: "😀", count: 1006)) == text, "2050 units")
}

/// `[gtin14, gtinOutcome(gtin14)]`, read from Node 22.
private let outcomeCases: [(gtin14: String, reading: ScanCodes.Reading?)] = [
    ("\(gtin)", .code("9506000134352")),
    ("00000000000000", .noProduct(.text)),
    ("00000000000017", .code("00000017")),
    ("00036000291452", .code("0036000291452")),
    ("04006381333931", .code("4006381333931")),
    ("10036000291459", .noProduct(.case)),
    ("99506000134355", .noProduct(.weighed)),
    ("0950600013435", nil),
    ("09506000134353", nil),
    ("0950600013435A", nil),
    ("00000001234565", .code("01234565")),
    ("00000123456784", .code("0000123456784")),
]

@Test func aGtin14IsSentAsTheLookupTakesItOrSaidToBeACaseOrWeighed() {
    for (gtin14, want) in outcomeCases {
        #expect(ScanCodes.gtinOutcome(gtin14) == want, "\(gtin14)")
    }
}

/// `[code, upcEToUpcA(code)]`, read from Node 22: the expansion for each last digit, and what is left alone.
private let upcECases: [(code: String, upcA: String)] = [
    ("04252614", "042100005264"),
    ("14252614", "142100005264"),
    ("24252614", "24252614"),
    ("0425261", "0425261"),
    ("042526140", "042526140"),
    ("0425261a", "0425261a"),
    ("", ""),
    ("01234507", "012000003457"),
    ("01234517", "012100003457"),
    ("01234527", "012200003457"),
    ("01234537", "012300000457"),
    ("01234547", "012340000057"),
    ("01234557", "012345000057"),
    ("01234567", "012345000067"),
    ("01234577", "012345000077"),
    ("01234587", "012345000087"),
    ("01234597", "012345000097"),
]

@Test func aUpcEIsWrittenAsItsUpcA() {
    for (code, want) in upcECases {
        #expect(ScanCodes.upcEToUpcA(code) == want, "\(code)")
    }
}

/// `[what is typed, the number looked up]`, read from Node 22 running the check in `viewScan`; nil is
/// "A barcode number has 8 to 14 digits…".
private let typedCases: [(typed: String, code: String?)] = [
    ("0 36000 29145 2", "036000291452"),
    ("036-000-291-452", "036000291452"),
    ("1234567", nil),
    ("12345678", "12345678"),
    ("12345678901234", "12345678901234"),
    ("123456789012345", nil),
    ("", nil),
    ("abc", nil),
    ("\u{660}\u{663}\u{666}\u{660}\u{660}\u{660}\u{662}\u{669}\u{661}\u{664}\u{665}\u{662}", nil),
    ("\u{FF10}\u{FF13}\u{FF16}\u{FF10}\u{FF10}\u{FF10}\u{FF12}\u{FF19}\u{FF11}\u{FF14}\u{FF15}\u{FF12}", nil),
    ("1234\u{1F600}5678", "12345678"),
    ("\u{663}12345678", "12345678"),
    (" 12345678 ", "12345678"),
    ("1.2.3.4.5.6.7.8", "12345678"),
]

@Test func aTypedNumberIsItsDigitsWhenThereAre8To14() {
    #expect(ScanCodes.typedNumberError == "A barcode number has 8 to 14 digits. Type all of them, including the small ones at each end.")
    for (typed, want) in typedCases {
        #expect(ScanCodes.typedNumber(typed) == want, "\(String(reflecting: typed))")
    }
}

@Test func theLinesUnderTheCameraAreThePages() {
    #expect(ScanCodes.scanHint == "Hold the barcode inside the box.")
    #expect(ScanCodes.noteClear == .milliseconds(2000))
    #expect(ScanCodes.moreFormats == ["qr_code", "micro_qr_code", "data_matrix", "databar", "databar_expanded", "databar_limited", "itf"])
}

@Test func theAiTableIsThePages() {
    // Each AI's length, by its first two digits, as `GS1_AI_LENGTH` has it.
    let lengths = GS1.aiLength.keys.sorted { $0.lexicographicallyPrecedes($1) }
        .map { "\(String(decoding: $0, as: UTF16.self)):\(GS1.aiLength[$0]!)" }.joined(separator: " ")
    #expect(lengths == "00:2 01:2 02:2 03:2 10:2 11:2 12:2 13:2 15:2 16:2 17:2 20:2 21:2 22:2 23:3 24:3 25:3 30:2 31:4 32:4 33:4 34:4 35:4 36:4 37:2 39:4 40:3 41:3 42:3 43:4 70:4 71:3 72:4 80:4 81:4 82:4 90:2 91:2 92:2 93:2 94:2 95:2 96:2 97:2 98:2 99:2")
    // Every AI's size, tie to a GTIN and parts, sorted by AI, written out and hashed (FNV-1a, 64 bits)
    // as the same lines in Node 22 hash `GS1_AIS`: 541 AIs, 7962 characters.
    let letter = [10: "N", 82: "X", 39: "Y", 65: "Z"]
    let written = GS1.ais.keys.sorted { $0.lexicographicallyPrecedes($1) }.map { key -> String in
        let ai = GS1.ais[key]!
        let parts = ai.parts.map { "\(letter[$0.set.count]!)\($0.min)-\($0.max)\($0.optional ? "?" : "")" }.joined(separator: ",")
        return "\(String(decoding: key, as: UTF16.self)):\(ai.size):\(ai.withGtin ? "+" : ""):\(parts)"
    }.joined(separator: " ")
    var hash: UInt64 = 0xCBF2_9CE4_8422_2325
    for byte in written.utf8 {
        hash ^= UInt64(byte)
        hash = hash &* 0x0000_0100_0000_01B3
    }
    #expect(GS1.ais.count == 541)
    #expect(written.utf8.count == 7962)
    #expect(hash == 0xB5D3_8984_A29F_3D40, "\(written)")
}
