/// "How much you ate": the amount card of `viewProduct` in public/app.js, with its words, as A7b of #31
/// builds it. The arithmetic is `Serving`'s; this is what the card says and what "Add it" sends.
///
/// What C3 and C4 of #31 bring is left out, and so are the page's words that point at it: asking the AI
/// for a serving the product lacks, "Type the serving size", "Photograph the label", and "These numbers
/// are wrong". A serving the AI guessed for this person on the website is used and said, as the page
/// does, since the server sends it with the product.
public enum ProductAmount {
    /// The amount field's name.
    public static let amountLabel = "How much you ate"
    /// The unit list's name.
    public static let countedIn = "Counted in"
    /// The calories' place while there is no amount.
    public static let enterAmount = "Enter how much you ate."

    /// The amount once `text` is typed into the field: `typeAmount`, with a lone comma read as the
    /// decimal point (`Numbers.withPoint`), so "1,5" is 1.5 servings where the page has no amount.
    public static func typed(_ s: Serving.Amount, _ text: String) -> Serving.Amount {
        Serving.typeAmount(s, Numbers.withPoint(text))
    }

    /// The line on the serving under the unit's line, or nil when the serving is the printed one: the
    /// AI's guess said as one, or no serving known. The page's sentence goes on to point at "Type the
    /// serving size" and "Photograph the label" (", or give the real one", ", or give the serving size
    /// from the package"); that part is left out until the app has them (C3, C4).
    public static func servingLine(_ p: Product) -> String? {
        guard let sv = Serving.productServing(p) else {
            return "No serving size is known for this product, so there is no amount to start from. Type how much you ate."
        }
        guard sv.guess else { return nil }
        let printed = p.servingGuess?.servingText ?? ""
        // The guess's own words, or when it has none, its weight and unit.
        let what = printed.isEmpty ? "\(JS.string(sv.grams)) \(Serving.unitWord(p))" : printed
        return "This serving size is the AI's guess, not what is printed: \(what). Check it against the package."
    }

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
