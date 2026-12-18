/// One food's numbers as the server sends them, any of them missing. The page reads each through
/// `num`, so a missing, negative or not finite number counts as 0. A number typed into a field is
/// turned into one with `Numbers.num(_: String)`, which reads it as the page does.
public protocol FoodNumbers {
    var grams: Double? { get }
    var calories: Double? { get }
    var proteinG: Double? { get }
    var carbsG: Double? { get }
    var fatG: Double? { get }
}

/// Calories, protein, carbs and fat, as `totals` in public/app.js returns them.
public struct Nutrients: Equatable, Sendable {
    public var calories: Double
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double

    public init(calories: Double, proteinG: Double, carbsG: Double, fatG: Double) {
        self.calories = calories
        self.proteinG = proteinG
        self.carbsG = carbsG
        self.fatG = fatG
    }

    /// `totals(items)`: each of the four added up over the foods, in order, each through `num`.
    public static func totals<Foods: Sequence>(_ items: Foods) -> Nutrients where Foods.Element: FoodNumbers {
        var t = Nutrients(calories: 0, proteinG: 0, carbsG: 0, fatG: 0)
        for item in items {
            t.calories += Numbers.num(item.calories)
            t.proteinG += Numbers.num(item.proteinG)
            t.carbsG += Numbers.num(item.carbsG)
            t.fatG += Numbers.num(item.fatG)
        }
        return t
    }
}
