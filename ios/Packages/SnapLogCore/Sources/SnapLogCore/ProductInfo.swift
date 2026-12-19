/// What the product screens say about a product, and the checks on its numbers, from public/app.js:
/// `productName`, `sourceText`, the credit the food databases' licences ask for (`creditParts`,
/// `creditSource`, and the parts `foodCredit` draws), the "Per 100 g" line, and `per100Problem` and
/// `productProblem`. docs/barcodes-and-food-data.md has the credit's reasons ("The credit and the ODbL").
public enum ProductInfo {
    /// A piece of the credit: text, or a link the screen draws as one.
    public enum CreditPart: Equatable, Sendable {
        case text(String)
        case link(href: String, text: String)
    }

    /// `productName(p)`: its name, or "Unnamed product" for an empty one.
    public static func productName(_ p: Product) -> String { p.name.isEmpty ? "Unnamed product" : p.name }

    /// `sourceText(p)`: whose numbers these are, for "Numbers from …".
    public static func sourceText(_ p: Product) -> String { sourceText(source: p.source, origin: p.origin, mine: p.mine) }

    /// `sourceText({ source, origin, mine })`. A correction's origin is named through the same words,
    /// as the page does with `sourceText({ source: p.origin })`.
    public static func sourceText(source: String, origin: String?, mine: Bool) -> String {
        if source == "off" { return "Open Food Facts" }
        if source == "usda" { return "USDA FoodData Central" }
        if source == "label" { return mine ? "a label you photographed" : "a label another person photographed" }
        if let origin, !origin.isEmpty { return "your own correction of \(sourceText(source: origin, origin: nil, mine: false))" }
        return "your own correction"
    }

    /// `creditParts(source, barcode)`: the credit for a source, or nil for one that needs none. Open
    /// Food Facts' names its licence and links the product's page, with the barcode's ASCII digits only.
    public static func creditParts(source: String?, barcode: String?) -> [CreditPart]? {
        if source == "off" {
            let digits = String(String.UnicodeScalarView((barcode ?? "").unicodeScalars.filter { $0.value >= 0x30 && $0.value <= 0x39 }))
            return [
                .text("Contains information from "),
                .link(href: "https://world.openfoodfacts.org/\(digits.isEmpty ? "" : "product/\(digits)")", text: "Open Food Facts"),
                .text(" contributors, which is made available here under the "),
                .link(href: "https://opendatacommons.org/licenses/odbl/1-0/", text: "Open Database License (ODbL)"),
                .text("."),
            ]
        }
        if source == "usda" {
            return [
                .text("Source: U.S. Department of Agriculture, Agricultural Research Service. "),
                .link(href: "https://fdc.nal.usda.gov/", text: "FoodData Central"),
                .text("."),
            ]
        }
        return nil
    }

    /// `creditSource(p)`: a person's correction of a database's product keeps that database's credit (#120).
    public static func creditSource(_ p: Product) -> String { p.origin ?? p.source }

    /// What `foodCredit(p)` draws: the credit's parts for this product, or nil.
    public static func credit(_ p: Product) -> [CreditPart]? { creditParts(source: creditSource(p), barcode: p.barcode) }

    /// The numbers line of the product and question screens: "Per 100 g: 480 kcal, protein 5 g, carbs
    /// 70 g, fat 20 g." and " Serving: …." when one is printed.
    public static func per100Line(_ p: Product) -> String {
        let w = Serving.unitWord(p)
        let numbers = "Per 100 \(w): \(JS.string(Numbers.round(p.kcal100g))) kcal, protein \(JS.string(p.protein100g)) g, "
            + "carbs \(JS.string(p.carbs100g)) g, fat \(JS.string(p.fat100g)) g."
        return p.servingText.isEmpty ? numbers : "\(numbers) Serving: \(p.servingText)."
    }

    /// `per100Problem(p)`: what is wrong with the numbers per 100 g (or ml), in words, or "". The unit is
    /// written as the product has it. As `Math.max` does, a macro that is not a number hides the others.
    public static func per100Problem(_ p: Product) -> String {
        if p.kcal100g > 900 {
            return "That is \(JS.string(Numbers.round(p.kcal100g))) calories in 100 \(p.unit), more than any food has. Check the calories and the serving size."
        }
        let macros = [p.protein100g, p.carbs100g, p.fat100g]
        if !macros.contains(where: \.isNaN), macros.contains(where: { $0 > 100 }) {
            return "That is more than 100 g of protein, carbs or fat in 100 \(p.unit). Check the numbers and the serving size."
        }
        return ""
    }

    /// `productProblem(p)`: what `ProductEdit` in server/barcode-routes.js refuses besides what `per100Problem`
    /// says, in words, or "". For a food with no barcode, whose numbers never reach that route (#207).
    /// Lengths are counted in UTF-16 units, as the page and the server's zod count them.
    public static func productProblem(_ p: Product) -> String {
        if JS.trim(p.name).isEmpty { return "Name the product." }
        if [p.name, p.brand, p.servingText].contains(where: { JS.trim($0).utf16.count > 120 }) {
            return "The name, brand and serving size as printed can each be at most 120 characters."
        }
        if let g = p.servingG, !(g > 0 && g <= 5000) {
            return "One serving can be at most 5,000 \(p.unit == "ml" ? "ml" : "g"). Check the serving size."
        }
        return ""
    }
}
