/// "Use up the N left": how many whole grams of a food, or of a few foods eaten together, fit in the
/// calories left, so the day never goes over (C2a of #31). This file is `useUpSplit` and `useUpTyped` in
/// public/app.js, ported exactly; `UseUp.Several` and `UseUp.One` (UseUpScreen.swift) are the screen's
/// state and words around them. docs/meals-photos-export.md ("Use up the N left") says what the page does,
/// and docs/ios.md ("Use up the N left: the split") how a screen uses this.
public enum UseUp {
    /// The most grams, and the most calories, one saved food may have (`Item` in server/meal-routes.js).
    public static let mostPerFood = 20000.0
    /// The most grams of a macro one saved food may have.
    public static let mostMacro = 2000.0

    /// A food as the split takes it (`useUpSplit`'s `foods`): its calories in one gram, and its grams of
    /// each macro in 100 g.
    public struct SplitFood: Equatable, Sendable {
        public var perGram: Double
        public var protein: Double
        public var carbs: Double
        public var fat: Double

        public init(perGram: Double, protein: Double = 0, carbs: Double = 0, fat: Double = 0) {
            self.perGram = perGram
            self.protein = protein
            self.carbs = carbs
            self.fat = fat
        }
    }

    /// A food held at the grams given (`{ index, grams, typing }`): the person typed them, or tapped Keep.
    /// `typing` marks the food whose field has the cursor.
    public struct Pin: Equatable, Sendable {
        public var index: Int
        public var grams: Double
        public var typing: Bool

        public init(index: Int, grams: Double, typing: Bool = false) {
            self.index = index
            self.grams = grams
            self.typing = typing
        }
    }

    /// One food's part of an answer: whole grams, and the calories and macros as they are shown and saved.
    public struct Row: Equatable, Sendable {
        public let grams: Double
        public let calories: Double
        public let proteinG: Double
        public let carbsG: Double
        public let fatG: Double
    }

    /// What the split gives (`useUpSplit`'s answer). The rows are what is saved: their calories add up
    /// to `calories`, at most the calories to use.
    public struct Answer: Equatable, Sendable {
        /// One for each food, in the foods' order.
        public let rows: [Row]
        /// Each food's grams before they were rounded down: the weights to share by next time.
        public let exact: [Double]
        /// The rows added up; the macros then rounded to a tenth.
        public let grams: Double
        public let calories: Double
        public let proteinG: Double
        public let carbsG: Double
        public let fatG: Double
        /// The calories left over.
        public let unused: Double
        /// Whether `unused` is worth telling the person ("37 kcal still unused"): 1 or more with no food
        /// left to refill, else more than rounding down to whole grams of the refilled foods can explain.
        public let showUnused: Bool
    }

    /// `useUpSplit(foods, weights, kcalToUse, pins)`: how much of each food uses up `kcalToUse`, the text
    /// of "Calories to use" as typed (read as the page's `num` reads it, so "" and "abc" are 0; at most
    /// 20,000), in whole grams rounded down. `weights` are how much of each food there is in the mix, in
    /// any scale (a missing one is 0; all 0 is equal shares). `pins` hold foods at the grams given, and
    /// the other foods share the calories that remain in proportion to their weights. A pin is cut to
    /// what fits in the calories alone, and the one being typed to what fits beside the other pins; if
    /// the pins still do not fit, all of them are scaled down together, each rounded down. A food with no
    /// calories that is not pinned keeps its weight as grams once anything is pinned. Nil when no
    /// calories can be counted (nothing pinned, and no food with calories and a weight).
    public static func split(_ foods: [SplitFood], weights: [Double], kcalToUse: String, pins: [Pin] = []) -> Answer? {
        let budget = JS.mathMin(Numbers.num(kcalToUse), mostPerFood)
        let perGram = foods.map { Numbers.num($0.perGram) }
        var w = foods.indices.map { Numbers.num($0 < weights.count ? weights[$0] : nil) }
        if !w.contains(where: { $0 > 0 }) { w = w.map { _ in 1 } }
        var held = Held()
        var typing = -1
        for p in pins {
            guard p.index >= 0 && p.index < foods.count else { continue }
            let g = JS.mathMin(Numbers.num(p.grams).rounded(.down), mostPerFood)
            held.set(p.index, perGram[p.index] > 0 ? JS.mathMin(g, (budget / perGram[p.index]).rounded(.down)) : g)
            if p.typing { typing = p.index }
        }
        if typing >= 0 && perGram[typing] > 0, let typed = held[typing] {
            let room = JS.mathMax(0, budget - held.kcal(perGram, skipping: typing))
            held.set(typing, JS.mathMin(typed, (room / perGram[typing]).rounded(.down)))
        }
        if held.kcal(perGram) > budget {
            let scale = budget / held.kcal(perGram)
            for i in held.order { held.set(i, (held[i]! * scale).rounded(.down)) }
        }

        let exact: [Double]
        if !held.isEmpty {
            let free = foods.indices.filter { held[$0] == nil && perGram[$0] > 0 }
            let rest = JS.mathMax(0, budget - held.kcal(perGram))
            var denom = free.reduce(0.0) { $0 + w[$1] * perGram[$1] }
            let equal = !(denom > 0) // the foods left to refill all weigh nothing: share equally
            if equal { denom = free.reduce(0.0) { $0 + perGram[$1] } }
            exact = w.indices.map { i in
                if let g = held[i] { return g }
                guard perGram[i] > 0 else { return w[i] }
                return denom > 0 ? (rest * (equal ? 1 : w[i])) / denom : 0
            }
        } else {
            let denom = w.indices.reduce(0.0) { $0 + w[$1] * perGram[$1] }
            guard denom > 0, denom.isFinite else { return nil }
            exact = w.map { budget * $0 / denom }
        }

        let grams = exact.map { $0.isFinite ? JS.mathMin($0.rounded(.down), mostPerFood) : 0 }
        let exactKcal = grams.indices.map { grams[$0] * perGram[$0] }
        var calories = exactKcal.map(JS.round)
        // Rounding each food's calories to the nearest could add up to more than was left (two foods at
        // 100.5 give 202); take one back from the foods that rounded up until the sum fits.
        let limit = budget.rounded(.down)
        var over = calories.reduce(0, +) - limit
        while over > 0 {
            var at = -1
            for i in calories.indices {
                guard calories[i] > exactKcal[i].rounded(.down) else { continue }
                if at < 0 || calories[i] - exactKcal[i] > calories[at] - exactKcal[at] { at = i }
            }
            if at < 0 { break }
            calories[at] -= 1
            over -= 1
        }
        func most(_ n: Double, _ i: Int) -> Double { JS.mathMin(Numbers.round1(n * grams[i] / 100), mostMacro) }
        let rows = grams.indices.map { i in
            Row(
                grams: grams[i], calories: calories[i],
                proteinG: most(foods[i].protein, i), carbsG: most(foods[i].carbs, i), fatG: most(foods[i].fat, i)
            )
        }
        func sum(_ key: KeyPath<Row, Double>) -> Double { rows.reduce(0) { $0 + $1[keyPath: key] } }
        let total = sum(\.calories)
        let unused = JS.mathMax(0, limit - total)
        let refilled = perGram.indices.filter { perGram[$0] > 0 && held[$0] == nil }.map { perGram[$0] }
        let noise = refilled.isEmpty ? 0 : refilled.reduce(0, +) + 0.5 * Double(refilled.count) + 1
        return Answer(
            rows: rows, exact: exact, grams: sum(\.grams), calories: total,
            proteinG: Numbers.round1(sum(\.proteinG)), carbsG: Numbers.round1(sum(\.carbsG)), fatG: Numbers.round1(sum(\.fatG)),
            unused: unused, showUnused: unused >= 1 && unused >= noise
        )
    }

    /// `useUpTyped(text)`: the grams a grams field's text means, a number of 0 or more, else nil (empty,
    /// "-5", "abc"). Read as `Number` reads it, so "1e3" is 1000 and "12,5" is nil.
    public static func typed(_ text: String) -> Double? {
        let t = JS.trim(text)
        let n = t.isEmpty ? Double.nan : JS.number(t)
        return n.isFinite && n >= 0 ? n : nil
    }

    /// The foods held, in the order each was first held, as the page's `Map` keeps them: the held calories
    /// are added up in that order, and a sum of Doubles depends on it.
    private struct Held {
        private(set) var order: [Int] = []
        private var grams: [Int: Double] = [:]

        var isEmpty: Bool { order.isEmpty }

        subscript(i: Int) -> Double? { grams[i] }

        mutating func set(_ i: Int, _ g: Double) {
            if grams[i] == nil { order.append(i) }
            grams[i] = g
        }

        /// `heldKcal(skip)`: the calories of the foods held, but `skip`'s.
        func kcal(_ perGram: [Double], skipping skip: Int = -1) -> Double {
            order.reduce(0) { $1 == skip ? $0 : $0 + grams[$1]! * perGram[$1] }
        }
    }
}
