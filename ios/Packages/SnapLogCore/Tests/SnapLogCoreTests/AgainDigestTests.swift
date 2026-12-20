import SnapLogCore
import Testing

// Logging a past meal again, against the page's own code (#31, C1). Scripts/again-digests.mjs runs
// `itemGrams`, `pickAgain`, `scaledItems` and the list's `refresh` and `search`, cut out of public/app.js,
// over inputs from the JavaScript tests' seeded generator, and prints the FNV-1a digest of each block of
// lines. These tests build the same inputs in the same order, write the same lines from the port, and pin
// the digests, so any input on which the two differ fails here. A block that differs is printed, to set
// beside `node ios/Packages/SnapLogCore/Scripts/again-digests.mjs <set> <block>`.

private struct Seeded {
    var seed: UInt64
    init(_ seed: UInt64) { self.seed = seed }
    mutating func next() -> Double {
        seed = (seed * 1664525 + 1013904223) % 4294967296
        return Double(seed) / 4294967296
    }
    /// `list[Math.floor(rnd() * list.length)]`.
    mutating func pick<T>(_ list: [T]) -> T { list[Int((next() * Double(list.count)).rounded(.down))] }
    /// `Math.floor(rnd() * n)`.
    mutating func below(_ n: Int) -> Int { Int((next() * Double(n)).rounded(.down)) }
}

private func fnv(_ text: String) -> UInt32 {
    var h: UInt32 = 2166136261
    for b in text.utf8 { h = (h ^ UInt32(b)) &* 16777619 }
    return h
}

/// Compares each block's digest with the page's, and prints a block that differs.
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

/// A number as the script's template literal writes it, and null as "null".
private func shown(_ x: Double?) -> String { x.map(JS.string) ?? "null" }

// The pieces of a portion, the script's own, in its order.
private let counts = ["1", "2", "3", "0", "00", "1.5", "0.5", "12", "100", "-1", "+1", "1 1/2", "1/2", "007", "2.", ".5", "\u{0661}", "\u{FF12}", ""]
private let words = [
    "cookie", "cookies", "cup", "cups", "slice", "slices", "can", "cans", "medium eggs", "mini muffins", "minis", "inch cookie", "cm roll",
    "yd rolls", "metre subs", "meters", "oz steak", "g cookies", "x 3 inch brownies", "whole", "tbsp", "Cookies", "COOKIES", "m", "x", "X",
    "\u{017F}lices", "\u{212A}iwis", "kg", "ML", "Lbs", "pieces", "egg and toast", "ANDy bars", "candy", "sandwich", "caf\u{00E9} bars", "_bars", "bars2",
]
private let weights = ["30", "45", "240", "355", "5000", "5001", "0", "0.4", "4.5", "100.25", "1e2", "\u{0661}\u{0662}", "\u{FF12}\u{FF10}", "2500", "113", "60", "0.05", "007"]
private let units = ["g", "G", "gram", "grams", "Grams", "GRAMS", "gram\u{017F}", "gr", "gs", "ml", "kg", "oz", "g.", "gramsy", "g_", "g1", "rams"]
private let eaches = [" each", " Each", " EACH", "  each", "\u{00A0}each", "\u{2028}each", "\u{180E}each", " ea.", " each!", "", "", ""]
private let prefixes = ["", "", "", "about ", "About ", "ABOUT\t", "about\u{00A0}", "about\u{FEFF}", "about\u{200B}", "~", "~ ", "approx. ", "abouts ", "about"]
private let spaces = ["", " ", "  ", "\u{00A0}", "\t", "\u{2028}", "\u{FEFF}", "\u{180E}", "\u{200B}", "\u{3000}"]
private let tails = [
    "", "", "", " (about 4.5 oz)", " of chicken", ", 1 apple (100 g)", " and 1 apple (100 g)", " (200 g)", " & fries", " + sauce", "; more",
    " (2 servings)", "x", "_", " AND chips", " band", " (45 g each)", " 3 4", "\u{1F36A}",
]
private let soup = ["(", ")", "~", "about ", "g", "grams", " ", "each", "and", "&", "+", ",", ";", "1", "2", "30", ".", "5", "x", "\u{00A0}", "-", "\u{212A}", "\u{1F36A}", "cookies"]

/// The script's `portionText`, drawing from the generator in the same order.
private func portionText(_ rnd: inout Seeded) -> String {
    let kind = rnd.below(7)
    let count = rnd.pick(counts)
    let word = rnd.pick(words)
    let weight = rnd.pick(weights)
    let unit = rnd.pick(units)
    let each = rnd.pick(eaches)
    let pre = rnd.pick(prefixes)
    let sp = rnd.pick(spaces)
    let tail = rnd.pick(tails)
    var text: String
    switch kind {
    case 0: text = "\(pre)\(weight)\(sp)\(unit)\(tail)"
    case 1: text = "\(count)\(sp)\(word) (\(pre)\(weight)\(sp)\(unit)\(each))\(tail)"
    case 2: text = "\(count) \(word) (\(weight) \(unit))\(tail)"
    case 3: text = "\(count)\(sp)\(word)\(tail)"
    case 4:
        let n = 50 + rnd.below(20)
        text = "\(String(repeating: "\u{1F36A}", count: n / 2))\(String(repeating: "a", count: n % 7)) (\(weight) \(unit))"
    default:
        text = ""
        let n = 1 + rnd.below(9)
        for _ in 0..<n { text += rnd.pick(soup) }
    }
    let outside = rnd.next()
    return outside < 0.1 ? "\(sp)\(text)\(rnd.pick(spaces))" : text
}

private func food(portion: String, grams: Double?) -> AgainFood {
    AgainFood(name: "", portion: portion, grams: grams, calories: 0, proteinG: 0, carbsG: 0, fatG: 0)
}

private let savedGrams: [Double?] = [nil, nil, nil, nil, 0, -5, 0.05, 130, 240.04, 20000, 1e300]

@Test func itemGramsReadsEachSeededPortionAsThePageDoes() {
    var rnd = Seeded(1854)
    var lines: [String] = []
    for _ in 0..<20000 {
        let portion = portionText(&rnd)
        let grams = rnd.pick(savedGrams)
        lines.append("\(shown(Again.itemGrams(food(portion: portion, grams: nil)))) \(shown(Again.itemGrams(food(portion: portion, grams: grams))))")
    }
    expectDigests("grams", lines, blockSize: 1000, [
        0x489C79EE, 0x800E5965, 0x818B5C2D, 0xBD560AFC, 0x0FAE25FD, 0x4A9AEC41, 0x9AEFD302, 0xF7E11D99, 0x8BCBFC43, 0xE57DB64F, 0x1F850300,
        0xF360C056, 0x93A7F6CB, 0x8D2429BD, 0x75D932F9, 0x0DAFEC76, 0x45284172, 0x6CAA44BA, 0xF7D7276F, 0x450E3AC7,
    ])
}

private let names = ["Rice", "Chicken breast", "Oats", "Milk, 2%", "Apple", "Cookie"]
private let kcals: [Double] = [0, 52, 130.5, 1000, 20000, 0.3]
private let macros: [[Double]] = [[0, 0, 0], [1.5, 20.25, 3.333], [100, 0, 0.05], [2000, 2000, 2000], [0.04, 0.05, 0.06]]
private let thumbs: [String?] = [nil, "", "qdrMrs1o5EbXYHDM"]
private let mealGrams: [Double?] = [nil, nil, 0, 0.1, 0.2, 40, 74.5, 122, 200, 5000, 20000]

/// The script's `randomMeal`: one to four foods, then the photo's tag.
private func randomMeal(_ rnd: inout Seeded, id: Int) -> Meal {
    let n = 1 + rnd.below(4)
    var items: [MealItem] = []
    for _ in 0..<n {
        let m = rnd.pick(macros)
        let name = rnd.pick(names)
        let portion = rnd.next() < 0.15 ? "" : portionText(&rnd)
        let grams = rnd.pick(mealGrams)
        let calories = rnd.pick(kcals)
        items.append(MealItem(name: name, portion: portion, grams: grams, calories: calories, proteinG: m[0], carbsG: m[1], fatG: m[2]))
    }
    let thumb = rnd.pick(thumbs)
    return Meal(id: id, day: "2026-12-08", title: "Meal \(id)", note: "", source: .manual, slot: nil, thumbV: thumb, hasThumb: thumb != nil, items: items)
}

@Test func pickAgainFindsTheWeightAndStartingAmountThePageDoes() {
    var rnd = Seeded(1960)
    var lines: [String] = []
    for i in 0..<4000 {
        let pick = AgainPick(randomMeal(&rnd, id: i + 1))
        lines.append("\(shown(pick.total)) \"\(pick.startAmount)\" \(pick.thumbFrom.map(String.init) ?? "undefined")")
    }
    expectDigests("picks", lines, blockSize: 1000, [0x188C8516, 0xF67AD9DA, 0x17477099, 0x93CC8073])
}

private let amounts = ["", "0", "1", "2", "0.5", "1e2", "236", "abc", "-1", " 3 ", "0x10", "1.5", "100000", "0.001", "1.", ".5", "0.33", "7", "250.25", "1e-7"]

@Test func scaledItemsScaleEachSeededMealAsThePageDoes() {
    var rnd = Seeded(1971)
    var lines: [String] = []
    for i in 0..<3000 {
        let pick = AgainPick(randomMeal(&rnd, id: i + 1))
        for k in 0..<3 {
            let amount = k == 0 ? pick.startAmount : rnd.pick(amounts)
            let foods = pick.scaled(amount)
            let text = foods.map { list in
                list.map { "\($0.name)/\($0.portion)/\(shown($0.grams))/\(shown($0.calories))/\(shown($0.proteinG))/\(shown($0.carbsG))/\(shown($0.fatG))" }
                    .joined(separator: ";")
            } ?? "null"
            lines.append("\"\(amount)\" \(text)")
        }
    }
    expectDigests("scaled", lines, blockSize: 1000, [
        0xCE540BA0, 0x43237F1E, 0x3DEB2E89, 0x532185AF, 0x945D05E4, 0xFA940A95, 0x9CF476BB, 0xC2B87B77, 0x62677907,
    ])
}

private let titleWords = [
    "Chicken", "chicken", "CHICKEN", "Stew", "stew", "Oats", "Rice", "Beans", "\u{039F}\u{0394}\u{039F}\u{03A3}", "\u{039F}\u{0394}\u{039F}\u{03A3} 2",
    "\u{0130}stanbul", "STRA\u{00DF}E", "Stra\u{00DF}e", "\u{212A}iwi", "Kiwi", "Caf\u{00E9}", "Cafe\u{0301}", "\u{1F355}", "Pizza", "half-and-half",
    "Mac & cheese", "\u{01C4}emal",
]
private let queries = [
    "", " ", "chicken", "CHICKEN", "chick", "Chicken stew", "stew  rice", "  oats ", "\u{03BF}\u{03B4}\u{03BF}\u{03C2}", "\u{03BF}\u{03B4}\u{03BF}\u{03C3}",
    "\u{03A3}", "i\u{0307}stanbul", "istanbul", "strasse", "stra\u{00DF}e", "kiwi", "caf\u{00E9}", "cafe\u{0301}", "\u{1F355}", "and", "&",
    "\u{00A0}rice\u{2028}", "nothing", "a\u{0000}b", "x\u{0085}y", "%_", "\u{01C6}", "piz",
]

/// The script's `listState`: the meals loaded, whether there are more, the server's last answer, the
/// search typed and the text of a failed search, drawn in the same order.
private func listState(_ rnd: inout Seeded) -> AgainList {
    func mealList(_ start: Int, _ rnd: inout Seeded) -> [Meal] {
        let n = rnd.below(9)
        var meals: [Meal] = []
        for i in 0..<n {
            let wordCount = 1 + rnd.below(3)
            var title: [String] = []
            for _ in 0..<wordCount { title.append(rnd.pick(titleWords)) }
            let foods = 1 + rnd.below(3)
            var items: [MealItem] = []
            for _ in 0..<foods {
                items.append(MealItem(name: rnd.pick(titleWords), portion: "", grams: nil, calories: 100, proteinG: 1, carbsG: 1, fatG: 1))
            }
            meals.append(Meal(
                id: start + i, day: "2026-12-08", title: title.joined(separator: " "), note: "", source: .manual, slot: nil, thumbV: nil,
                hasThumb: false, items: items
            ))
        }
        return meals
    }
    let meals = mealList(1, &rnd)
    let more = rnd.next() < 0.4
    let q = rnd.pick(queries)
    let foundKind = rnd.below(3)
    var found: AgainList.Found?
    if foundKind != 0 {
        let foundQ = foundKind == 1 ? q : rnd.pick(queries)
        found = AgainList.Found(q: foundQ, meals: mealList(100, &rnd))
    }
    let failedKind = rnd.below(4)
    let failed: String? = failedKind == 0 ? q : failedKind == 1 ? rnd.pick(queries) : nil
    return AgainList(meals: meals, more: more, found: found, q: q, failed: failed)
}

@Test func theListShowsAndAsksWhatThePageDoesForEachSeededSearch() {
    var rnd = Seeded(1992)
    var lines: [String] = []
    for _ in 0..<6000 {
        let list = listState(&rnd)
        let shownMeals = list.shown
        let texts = shownMeals.isEmpty ? [list.emptyLine] : list.partialLine.map { [$0] } ?? []
        var typed = list
        let url = typed.type(list.q).map { "GET \($0)" } ?? "null"
        lines.append("\(shownMeals.map { String($0.id) }.joined(separator: ",")) | \(texts.joined(separator: " / ")) | \(url)")
    }
    expectDigests("lists", lines, blockSize: 1000, [0x756FFEF7, 0x2042A78E, 0x9B06F17A, 0x90C9540E, 0xFEF2FC90, 0xCEE848C2])
}

private let casePieces = [
    "\u{03A3}", "\u{0391}\u{03A3}", "\u{039F}\u{0394}\u{039F}\u{03A3}", " ", "\u{03A3}.", "'\u{03A3}", "\u{0391}\u{03A3}'", "\u{0391}'\u{03A3}", "\u{0130}", "I",
    "\u{1E9E}", "\u{00DF}", "\u{01C4}", "\u{01C5}", "K", "\u{212A}", "\u{00C9}", "E\u{0301}", "\u{0391}\u{03A3}\u{0301}", "\u{1F355}", "\u{03A9}", "\u{2126}", "a",
    "A", "\u{216B}", "\u{24B6}", "\u{1F88}", "\u{13A0}", "\u{AB70}", "\u{10400}", "\u{00AD}", "-", "1", "\u{0345}", "\u{03A3}\u{0345}", "Z",
]

@Test func toLowerCaseLowersEachSeededTextAsJavaScriptDoes() {
    var rnd = Seeded(2001)
    var lines: [String] = []
    for _ in 0..<5000 {
        let n = 1 + rnd.below(6)
        var text = ""
        for _ in 0..<n { text += rnd.pick(casePieces) }
        lines.append("\"\(JS.toLowerCase(text))\"")
    }
    expectDigests("lower", lines, blockSize: 1000, [0x38A8A1C7, 0xAE74FA7A, 0xAEFBF482, 0xF917C8F4, 0xE6C21934])
}
