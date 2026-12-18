/// GS1's rules for finding a product's number (its GTIN) in a code a camera reads (issue #100), from
/// public/app.js: `GS1_SYMBOLOGY_IDS`, `GS1_AI_TABLE`, `GS1_CHARSETS`, `GS1_AIS`, `GS1_AI_LENGTH`,
/// `GTIN_QUALIFIERS`, `allDigits`, `gs1DataFits`, `gtinCheckDigitOk`, `gtinFromElementString`,
/// `gtinOfElements` and `gtinFromDigitalLink`. docs/barcodes-and-food-data.md says what each rule is
/// for and which GS1 standard it is from.
///
/// The text in a code was printed by a stranger. As in the page, it is walked a unit at a time with no
/// pattern that could backtrack, and only digits leave here.
///
/// JavaScript strings are UTF-16, and the page cuts, counts and compares them a UTF-16 unit at a
/// time, so this works on `[UInt16]`, never on Swift's `Character`s or `==` between Strings: Swift
/// takes the Kelvin sign for "K" and the Greek question mark for ";" (canonical equivalents), and
/// counts an emoji as one character, where the page sees other characters and two units.
public enum GS1 {
    /// `GS`: how a reader passes on GS1's FNC1 separator (General Specifications 26.0, 7.8.4).
    static let gs: UInt16 = 0x1D

    /// `GS1_SYMBOLOGY_IDS`: the identifiers of GS1 Data Matrix, GS1 QR Code and GS1 DataBar (7.8),
    /// which a reader may put before an element string. Any other "]" start is not taken for one.
    static let symbologyIds: [[UInt16]] = ["]d2", "]Q3", "]e0"].map { Array($0.utf16) }

    /// `GS1_AI_TABLE`, line for line as the page has it: every GS1 Application Identifier, from GS1's
    /// Barcode Syntax Dictionary (github.com/gs1/gs1-syntax-dictionary), under the Apache License 2.0
    /// (public/vendor/gs1-syntax-dictionary.LICENSE.txt, which the app shows in full from Settings). The
    /// Dictionary's header names these copyright holders:
    ///   Copyright (c) 2020-2021 BWIPP project. https://bwipp.terryburton.co.uk/
    ///   Copyright (c) 2020-2021 Zint Project. https://zint.org.uk/
    ///   Copyright (c) 2021-2026 GS1 AISBL
    /// This table is changed from it: reformatted into a compact form (each entry one short code such as 10+=X..20, many to a line) and
    /// reduced to each identifier's
    /// number or range, whether its length is predefined, whether it goes with a GTIN, and the length and
    /// character set of its parts. Each entry is the AI or a range, "*" when its length is predefined
    /// (so no separator follows it), "+" when GS1 says it goes with a GTIN, then its parts: N digits,
    /// X set 82, Y set 39, Z base64url; "N6" exactly 6, "X..20" 1 to 20 (only a last part varies),
    /// "[...]" a part that may be left off at the end.
    static let aiTable = [
        "00*=N18 01*=N14 02*=N14 03*=N14 10+=X..20 11*+=N6 12*=N6 13*+=N6 15*+=N6 16*+=N6 17*+=N6 20*+=N2 ",
        "21+=X..20 22+=X..20 235+=X..28 240+=X..30 241+=X..30 242+=N..6 243+=X..20 250+=X..30 251+=X..30 ",
        "253=N13,[X..17] 254=X..20 255=N13,[N..12] 30+=N..8 3100-3105*+=N6 3110-3115*+=N6 3120-3125*+=N6 ",
        "3130-3135*+=N6 3140-3145*+=N6 3150-3155*+=N6 3160-3165*+=N6 3200-3205*+=N6 3210-3215*+=N6 ",
        "3220-3225*+=N6 3230-3235*+=N6 3240-3245*+=N6 3250-3255*+=N6 3260-3265*+=N6 3270-3275*+=N6 ",
        "3280-3285*+=N6 3290-3295*+=N6 3300-3305*+=N6 3310-3315*+=N6 3320-3325*+=N6 3330-3335*+=N6 ",
        "3340-3345*+=N6 3350-3355*+=N6 3360-3365*+=N6 3370-3375*+=N6 3400-3405*+=N6 3410-3415*+=N6 ",
        "3420-3425*+=N6 3430-3435*+=N6 3440-3445*+=N6 3450-3455*+=N6 3460-3465*+=N6 3470-3475*+=N6 ",
        "3480-3485*+=N6 3490-3495*+=N6 3500-3505*+=N6 3510-3515*+=N6 3520-3525*+=N6 3530-3535*+=N6 ",
        "3540-3545*+=N6 3550-3555*+=N6 3560-3565*+=N6 3570-3575*+=N6 3600-3605*+=N6 3610-3615*+=N6 ",
        "3620-3625*+=N6 3630-3635*+=N6 3640-3645*+=N6 3650-3655*+=N6 3660-3665*+=N6 3670-3675*+=N6 ",
        "3680-3685*+=N6 3690-3695*+=N6 37=N..8 3900-3909=N..15 3910-3919=N3,N..15 3920-3929+=N..15 ",
        "3930-3939=N3,N..15 3940-3943=N4 3950-3955=N6 400=X..30 401=X..30 402=N17 403=X..30 410*=N13 411*=N13 ",
        "412*=N13 413*=N13 414*=N13 415*=N13 416*=N13 417*=N13 420=X..20 421=N3,X..9 422+=N3 ",
        "423+=N3,[N3],[N3],[N3],[N3] 424+=N3 425+=N3,[N3],[N3],[N3],[N3] 426+=N3 427+=X..3 4300=X..35 4301=X..35 ",
        "4302=X..70 4303=X..70 4304=X..70 4305=X..70 4306=X..70 4307=X2 4308=X..30 4309=N10,N10 4310=X..35 ",
        "4311=X..35 4312=X..70 4313=X..70 4314=X..70 4315=X..70 4316=X..70 4317=X2 4318=X..20 4319=X..30 ",
        "4320=X..35 4321=N1 4322=N1 4323=N1 4324=N6,N4 4325=N6,N4 4326=N6 4330=N6,[X1] 4331=N6,[X1] 4332=N6,[X1] ",
        "4333=N6,[X1] 7001+=N13 7002+=X..30 7003+=N6,N4 7004+=N..4 7005+=X..12 7006+=N6 7007+=N6,[N6] 7008+=X..3 ",
        "7009+=X..10 7010+=X..2 7011+=N6,[N4] 7020+=X..20 7021+=X..20 7022+=X..20 7023=X..30 7030+=N3,X..27 ",
        "7031+=N3,X..27 7032+=N3,X..27 7033+=N3,X..27 7034+=N3,X..27 7035+=N3,X..27 7036+=N3,X..27 ",
        "7037+=N3,X..27 7038+=N3,X..27 7039+=N3,X..27 7040=N1,X1,X1,X1 7041=X..4 710+=X..20 711+=X..20 ",
        "712+=X..20 713+=X..20 714+=X..20 715+=X..20 716+=X..20 717+=X..20 7230+=X2,X..28 7231+=X2,X..28 ",
        "7232+=X2,X..28 7233+=X2,X..28 7234+=X2,X..28 7235+=X2,X..28 7236+=X2,X..28 7237+=X2,X..28 ",
        "7238+=X2,X..28 7239+=X2,X..28 7240+=X..20 7241=N2 7242=X..25 7250=N8 7251=N8,N4 7252=N1 7253=X..40 ",
        "7254=X..40 7255=X..10 7256=X..90 7257=X..70 7258=X3 7259=X..40 8001+=N4,N5,N3,N1,N1 8002=X..20 ",
        "8003=N1,N13,[X..16] 8004=X..30 8005+=N6 8006=N14,N4 8007=X..34 8008+=N6,N2,[N2],[N2] 8009+=X..50 ",
        "8010=Y..30 8011=N..12 8012+=X..20 8013=X..25 8014+=X..25 8017=N18 8018=N18 8019=N..10 8020=X..25 ",
        "8026=N14,N4 8030+=Z..90 8040+=N15 8041+=N15 8042+=N32 8043+=N18,[N..2] 8110=X..70 8111=N4 8112=X..70 ",
        "8200+=X..70 90=X..30 91-99=X..90 ",
    ].joined()

    /// `GS1_CHARSETS`: the characters each kind of part may hold (General Specifications 7.11).
    static let charsets: [Character: String] = [
        "N": "0123456789",
        "X": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!\"%&'()*+,-./:;<=>?_",
        "Y": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ#-/",
        "Z": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_=",
    ]

    /// One part of an AI's data: the units it may hold and how many.
    struct Part: Sendable {
        let set: Set<UInt16>
        let min: Int
        let max: Int
        let optional: Bool
    }

    /// An AI's entry in `GS1_AIS`: its data's whole length when GS1 predefines it, else 0; whether GS1
    /// ties it to a GTIN; and its parts.
    struct AI: Sendable {
        let size: Int
        let withGtin: Bool
        let parts: [Part]
    }

    /// `GS1_AIS` and `GS1_AI_LENGTH`, made from the table as the page makes them.
    static let tables: (ais: [[UInt16]: AI], aiLength: [[UInt16]: Int]) = {
        var ais: [[UInt16]: AI] = [:]
        var aiLength: [[UInt16]: Int] = [:]
        for entry in aiTable.split(separator: " ") {
            let halves = entry.split(separator: "=")
            let head = halves[0]
            let range = head.filter { $0 != "*" && $0 != "+" }.split(separator: "-")
            let from = String(range[0])
            let to = range.count > 1 ? String(range[1]) : from
            let parts = halves[1].split(separator: ",").map { p -> Part in
                let optional = p.first == "["
                let bare = optional ? p.dropFirst().dropLast() : p[...]
                let variable = bare.contains("..")
                let max = Int(bare.dropFirst(variable ? 3 : 1))!
                return Part(set: Set(charsets[bare.first!]!.utf16), min: variable ? 1 : max, max: max, optional: optional)
            }
            let size = head.contains("*") ? parts.reduce(0) { $0 + $1.max } : 0
            for n in Int(from)!...Int(to)! {
                // `String(n).padStart(from.length, "0")`
                let digits = String(n)
                let ai = Array((String(repeating: "0", count: Swift.max(0, from.count - digits.count)) + digits).utf16)
                ais[ai] = AI(size: size, withGtin: head.contains("+"), parts: parts)
                aiLength[Array(ai.prefix(2))] = ai.count
            }
        }
        return (ais, aiLength)
    }()

    static var ais: [[UInt16]: AI] { tables.ais }
    static var aiLength: [[UInt16]: Int] { tables.aiLength }

    /// The GTIN's own AI.
    static let gtinAI: [UInt16] = Array("01".utf16)

    /// `GTIN_QUALIFIERS`: the key qualifiers that may follow a GTIN in a Digital Link address, in the
    /// only order allowed (URI Syntax 1.7.0, 4.5): 22, then 10, then 21, each at most once; or 235 alone.
    static let gtinQualifiers: [[UInt16]] = ["22", "10", "21", "235"].map { Array($0.utf16) }

    /// `allDigits(s)`: at least one unit, and every one an ASCII digit.
    static func allDigits(_ s: [UInt16]) -> Bool {
        !s.isEmpty && s.allSatisfy(JS.isDigit)
    }

    /// `gs1DataFits(ai, data)`: whether an AI's data is what GS1 defines for it, each part's length and
    /// characters in order.
    static func dataFits(_ ai: AI, _ data: [UInt16]) -> Bool {
        var at = 0
        for part in ai.parts {
            if at == data.count && part.optional { return true }
            let take = part.min == part.max ? part.max : data.count - at
            if take < part.min || take > part.max || at + take > data.count { return false }
            for i in at..<(at + take) where !part.set.contains(data[i]) { return false }
            at += take
        }
        return at == data.count
    }

    /// `gtinCheckDigitOk(digits)`: whether 8 to 14 digits end in the right GTIN check digit.
    static func gtinCheckDigitOk(_ digits: [UInt16]) -> Bool {
        if digits.count < 8 || digits.count > 14 || !allDigits(digits) { return false }
        let g = [UInt16](repeating: zero, count: 14 - digits.count) + digits
        var sum = 0
        for i in 0..<13 { sum += Int(g[i] - zero) * (i % 2 == 0 ? 3 : 1) }
        return (10 - sum % 10) % 10 == Int(g[13] - zero)
    }

    /// `gtinFromElementString(text)`: the GTIN-14 in a GS1 element string, or nil. Takes the string as
    /// a reader passes it on (each AI's digits, then its data, then a GS unless the AI's length is
    /// predefined), with or without a symbology identifier above or a leading GS, or as printed under a
    /// barcode, each AI in parentheses. Nothing is taken unless every element passes `gtinOfElements`.
    public static func gtinFromElementString(_ text: String) -> String? {
        gtinFromElementString(Array(text.utf16)).map { String(decoding: $0, as: UTF16.self) }
    }

    static func gtinFromElementString(_ text: [UInt16]) -> [UInt16]? {
        var s = text
        if symbologyIds.contains(Array(s.prefix(3))) { s.removeFirst(3) }
        if s.first == gs { s.removeFirst() }
        let bracketed = s.first == open
        var elements: [(ai: [UInt16], data: [UInt16])] = []
        // Each pass takes one element and moves on at least one unit, so there are never more passes
        // than units. The bound holds it to that, should a change here stop the moving on.
        var i = 0
        while i < s.count {
            if elements.count == s.count { return nil }
            var end: Int
            if bracketed {
                end = s[(i + 1)...].firstIndex(of: open) ?? s.count
                let element = Array(s[(i + 1)..<end]) // "AI)data"
                if let close = element.firstIndex(of: closeParen) {
                    elements.append((Array(element[..<close]), Array(element[(close + 1)...])))
                } else {
                    elements.append(([], element))
                }
            } else {
                let ai = slice(s, i, i + (aiLength[slice(s, i, i + 2)] ?? 2))
                let size = ais[ai]?.size ?? 0
                end = i + ai.count + size
                if size == 0 {
                    end = s[i...].firstIndex(of: gs) ?? s.count
                }
                elements.append((ai, slice(s, i + ai.count, end)))
                if end < s.count && s[end] == gs { end += 1 } // a GS may follow even a predefined length
            }
            i = end
        }
        return gtinOfElements(elements)
    }

    /// `gtinOfElements(elements)`: the GTIN-14 in a list of AIs and their data, or nil. Each AI must be
    /// one GS1 defines and its data what GS1 defines for it; no AI may appear twice; one must be 01; and
    /// every other must be one GS1 ties to a GTIN.
    static func gtinOfElements(_ elements: [(ai: [UInt16], data: [UInt16])]) -> [UInt16]? {
        var seen = Set<[UInt16]>()
        for (ai, data) in elements {
            guard let known = ais[ai], !seen.contains(ai), dataFits(known, data) else { return nil }
            if ai != gtinAI && !known.withGtin { return nil }
            seen.insert(ai)
        }
        return seen.contains(gtinAI) ? elements.first { $0.ai == gtinAI }!.data : nil
    }

    /// `gtinFromDigitalLink(text)`: the GTIN-14 in a GS1 Digital Link address, or nil. The GTIN is the
    /// path segment after a segment "01", and only key qualifiers may follow it, each with a value GS1
    /// allows; any path before it is the brand's own, but may not hold another "01". The standard
    /// writes it as 14 digits; 8, 12 and 13 are its older forms.
    public static func gtinFromDigitalLink(_ text: String) -> String? {
        gtinFromDigitalLink(Array(text.utf16)).map { String(decoding: $0, as: UTF16.self) }
    }

    static func gtinFromDigitalLink(_ text: [UInt16]) -> [UInt16]? {
        if !startsLowercased(text, "https://") && !startsLowercased(text, "http://") { return nil }
        // The URL parser drops a tab, a line break, and any space or control character at either end,
        // and reads "\" as "/", so text holding one could mean one thing to it and another to a person.
        // No address holds one, so such text is not taken for one.
        if text.contains(where: { $0 <= 0x20 || $0 == 0x5C }) { return nil }
        // `new URL(text).pathname.split("/").slice(1).map(decodeURIComponent)`, nil where either throws.
        guard let path = JS.urlPath(text) else { return nil }
        var segments: [[UInt16]] = []
        for segment in path {
            guard let decoded = JS.decodeURIComponent(Array(segment)) else { return nil }
            segments.append(decoded)
        }
        if segments.last == [] { segments.removeLast() }
        // Walk back over the qualifiers. Each must come before the one after it in `gtinQualifiers`,
        // and 235 stands alone, so nothing but the GTIN may come before it.
        var end = segments.count
        var below = gtinQualifiers.count
        while end >= 4 && below > 0 {
            guard let rank = gtinQualifiers.firstIndex(of: segments[end - 2]), rank < below,
                  dataFits(ais[segments[end - 2]]!, segments[end - 1])
            else { break }
            end -= 2
            below = segments[end] == gtinQualifiers[3] ? 0 : rank
        }
        if end < 2 || segments[end - 2] != gtinAI || segments[..<(end - 2)].contains(gtinAI) { return nil }
        let value = segments[end - 1]
        if ![8, 12, 13, 14].contains(value.count) || !allDigits(value) { return nil }
        return [UInt16](repeating: zero, count: 14 - value.count) + value
    }

    /// `text.slice(0, 8).toLowerCase().startsWith(prefix)` for an ASCII prefix of at most 8 units.
    /// Lowercasing is ASCII only here: no other character's lowercase starts with a letter of
    /// "https://", "http://" or "www." (only the Kelvin sign and "İ" lowercase to ASCII, as "k" and "i").
    static func startsLowercased(_ text: [UInt16], _ prefix: String) -> Bool {
        let p = Array(prefix.utf16)
        guard text.count >= p.count else { return false }
        for i in 0..<p.count where asciiLower(text[i]) != p[i] { return false }
        return true
    }

    static func asciiLower(_ c: UInt16) -> UInt16 {
        c >= 0x41 && c <= 0x5A ? c + 0x20 : c
    }

    /// JavaScript's `s.slice(from, to)` for indexes that are not negative: cut to the string, and
    /// empty when `to` is not after `from`.
    static func slice(_ s: [UInt16], _ from: Int, _ to: Int) -> [UInt16] {
        let start = min(from, s.count)
        let end = min(to, s.count)
        return end > start ? Array(s[start..<end]) : []
    }

    static let zero: UInt16 = 0x30
    static let open: UInt16 = 0x28 // (
    static let closeParen: UInt16 = 0x29 // )
}
