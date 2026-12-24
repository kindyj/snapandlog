/// "How much you ate": the amount card of `viewProduct` in public/app.js, with its words, as A7b, C4 and C3
/// of #31 build it. The arithmetic is `Serving`'s; this is what the card says and what "Add it" sends.
public enum ProductAmount {
    /// The screen's title: a scanned product's, or a food from a label with no barcode's.
    public static func title(_ p: Product) -> String {
        p.barcode == nil ? "Food from a label" : "Scanned food"
    }

    /// The amount field's name.
    public static let amountLabel = "How much you ate"
    /// The unit list's name.
    public static let countedIn = "Counted in"
    /// The calories' place while there is no amount, unless "Add it" has just said why under the field.
    public static let enterAmount = "Enter how much you ate."
    /// Said of an amount that is typed and is none: 0, or no number.
    public static let notAnAmount = "The amount must be a number above 0."

    /// What "Add it" says under the field when `body` is nil: what to type into an empty one, else what
    /// is wrong with what it holds.
    public static func words(held s: Serving.Amount) -> String {
        JS.trim(s.amount).isEmpty ? MissingField.amountEaten : notAnAmount
    }

    /// The amount once `text` is typed into the field: `typeAmount`, with a lone comma read as the
    /// decimal point (`Numbers.withPoint`), so "1,5" is 1.5 servings where the page has no amount.
    public static func typed(_ s: Serving.Amount, _ text: String) -> Serving.Amount {
        Serving.typeAmount(s, Numbers.withPoint(text))
    }

    /// The line on the serving under the unit's line, or nil when the serving is the printed one: the
    /// AI's guess said as one, or no serving known, which says so while the AI is being asked for one
    /// (`asking`, the page's `s.asking`).
    public static func servingLine(_ p: Product, asking: Bool) -> String? {
        guard let sv = Serving.productServing(p) else {
            if asking { return "No serving size is known for this product. Asking the AI for the usual one…" }
            return "No serving size is known for this product, so there is no amount to start from. Type how much you ate, "
                + "or give the serving size from the package."
        }
        guard sv.guess else { return nil }
        let printed = p.servingGuess?.servingText ?? ""
        // The guess's own words, or when it has none, its weight and unit.
        let what = printed.isEmpty ? "\(JS.string(sv.grams)) \(Serving.unitWord(p))" : printed
        return "This serving size is the AI's guess, not what is printed: \(what). Check it against the package, or give the real one."
    }

    /// Under the serving line, whenever there is one: opens "Fix the numbers" (`ProductEditForm`).
    public static let typeTheServing = "Type the serving size"
    /// Beside it, for a product with a barcode: opens the label screen for it (`LabelScreen.Why.noServing`).
    public static let photographTheLabel = "Photograph the label"
    /// Under the card, for a product with a barcode: opens "Fix the numbers" too.
    public static let theseNumbersAreWrong = "These numbers are wrong"
    /// Under the card instead, for a food from a label with no barcode: back to the label's form, as it was.
    public static let checkTheNumbersAgain = "Check the numbers again"

    /// `addToDayText()`: "Add it to today", "Add it to yesterday", or "Add it to " and the day as Today
    /// names it (`dayName`, the page's `dayLabel`: "Mon, Dec 7").
    public static func addLabel(dayName: String) -> String {
        let named = dayName == "Today" || dayName == "Yesterday" ? dayName.lowercased() : dayName
        return "Add it to \(named)"
    }

    /// The meal "Add it" saves (POST /api/meals), or nil while there is no amount: the food as one item
    /// (`Serving.item`), its name as the meal's title, no note and no photo, `source: "manual"`, on the
    /// day and part of the day given.
    public static func body(_ p: Product, _ s: Serving.Amount, day: String, slot: String) -> MealBody? {
        guard let item = Serving.item(p, s) else { return nil }
        let food = MealBody.Item(
            name: item.name, portion: item.portion, grams: item.grams, calories: item.calories,
            proteinG: item.proteinG, carbsG: item.carbsG, fatG: item.fatG
        )
        return MealBody(day: day, source: .manual, note: "", items: [food], slot: slot, title: item.name, thumb: .keep, thumbFrom: nil)
    }
}
