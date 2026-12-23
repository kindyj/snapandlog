/// "Fix the numbers": `viewProductEdit` in public/app.js, with its words, as C4 of #31 builds it. The amount
/// screen opens it with "These numbers are wrong" or "Type the serving size" (`openEdit` in `viewProduct`);
/// Save my numbers sends the product's numbers per 100 g (or ml) as this person's own (PUT
/// /api/foods/barcode/:code), and the amount screen then shows the answer (`Serving.afterServingChange`).
///
/// What the page's browser checks before the page's own code runs is checked here, in the same order (the
/// form's fields from the top, as Safari's interactive validation finds the first that fails), then the
/// page's own check (`per100Problem`). What gets through is sent as the page sends it, and a name of only
/// spaces is sent too, as the page sends it: the server says "name: Name the product.".
public struct ProductEditForm: Equatable, Sendable {
    public var name: String
    public var brand: String
    /// "Measured in": "g" or "ml".
    public var unit: String
    /// The four numbers in 100 g (or ml), as typed.
    public var kcal: String
    public var protein: String
    public var carbs: String
    public var fat: String
    /// "One serving (g)", as typed; "" for none.
    public var servingG: String
    /// "As printed".
    public var servingText: String
    /// What stopped the last save, said in the form: Safari's words for a field, `per100Problem`'s, or the
    /// server's refusal. Nil when nothing did.
    public var error: String?
    /// The form without its refusal: what a sentence for an empty field watches, so that dropping the
    /// refusal is not taken for typing.
    public var typed: Self {
        var form = self
        form.error = nil
        return form
    }

    /// `openEdit`: the product's own name, brand, unit and numbers; its serving in grams when one is known
    /// that is not the AI's guess (the record's, or the weight in its printed text), else none.
    public init(_ p: Product) {
        name = p.name
        brand = p.brand
        unit = p.unit
        kcal = JS.string(p.kcal100g)
        protein = JS.string(p.protein100g)
        carbs = JS.string(p.carbs100g)
        fat = JS.string(p.fat100g)
        if let servingG = p.servingG {
            self.servingG = JS.string(servingG)
        } else if let sv = Serving.productServing(p), !sv.guess {
            servingG = JS.string(sv.grams)
        } else {
            servingG = ""
        }
        servingText = p.servingText
        error = nil
    }

    /// Whether anything typed or chosen differs from `opened`, the form as it opened. What stopped a save
    /// is not something typed, so it does not count.
    public func differs(from opened: ProductEditForm) -> Bool {
        var typed = self
        typed.error = opened.error
        return typed != opened
    }

    // MARK: The words

    public static let title = "Fix the numbers"
    /// The form's way back to the amount screen, which keeps nothing typed: the page's "‹ Back".
    public static let back = "Back"
    public static let intro = "Type the numbers from your package. They are saved for you alone: the next time you scan it you get these."
    public static let nameLabel = "Name"
    public static let brandLabel = "Brand"
    public static let measuredIn = "Measured in"
    /// One of "Measured in"'s choices: the value sent, and its words.
    public struct UnitChoice: Equatable, Sendable {
        public let value: String
        public let label: String
    }

    /// "Measured in"'s choices, in the page's order.
    public static let units = [UnitChoice(value: "g", label: "Grams"), UnitChoice(value: "ml", label: "Millilitres")]
    public static let kcalLabel = "kcal"
    public static let proteinLabel = "Protein g"
    public static let carbsLabel = "Carbs g"
    public static let fatLabel = "Fat g"
    public static let printedLabel = "As printed"
    public static let printedPlaceholder = "e.g. 2 tbsp (32g)"
    public static let save = "Save my numbers"
    public static let saving = "Saving…"

    /// "In 100 g:" or "In 100 ml:", over the four numbers.
    public var per100: String { "In \(unit == "ml" ? "100 ml" : "100 g"):" }
    /// "One serving (g)": the unit as chosen, as the page writes `f.unit`.
    public var servingLabel: String { "One serving (\(unit))" }

    // MARK: What is typed

    /// The page's `maxlength="120"` on the name, the brand and "As printed": the server's bound on each,
    /// counted in UTF-16 units as JavaScript and the server count a string's length.
    public static let textMax = 120

    /// What a text field keeps of what is typed or pasted: at most `textMax` UTF-16 units, cut at the end of
    /// a whole character, as `maxlength` stops a browser.
    public static func limited(_ text: String) -> String {
        var kept = text
        while kept.utf16.count > textMax { kept.removeLast() }
        return kept
    }

    // MARK: Save my numbers

    /// The fields that take the cursor, from the top of the form.
    public enum Field: Hashable, Sendable {
        case name, kcal, protein, carbs, fat, servingG
    }

    /// What Save my numbers does.
    public enum Check: Equatable, Sendable {
        /// A required field is empty: nothing is sent, and the cursor goes to it, as Safari does for a
        /// `required` field and as the app does for every one.
        case missing(Field)
        /// Not sent, for this reason, said in the form. The cursor goes to the field when the reason is one
        /// field's (Safari's words); `per100Problem`'s, about the numbers together, names none.
        case refused(String, Field?)
        case send(ProductEditBody)
    }

    /// What is said when `check` answers `.missing(field)`. The serving is not required here.
    public static func words(missing field: Field, unit: String) -> String {
        switch field {
        case .name: MissingField.name
        case .kcal: MissingField.calories
        case .protein: MissingField.protein
        case .carbs: MissingField.carbs
        case .fat: MissingField.fat
        case .servingG: MissingField.servingSize(unit: unit)
        }
    }

    /// Safari's checks of the form, field by field from the top, then `per100Problem` on the body the page
    /// builds (`save` in `viewProductEdit`). `p` is the product the form is for: a fix to a label this
    /// person photographed stays a label, and anything else is a correction.
    public func check(for p: Product) -> Check {
        // `required` on the name: only an empty field is missing, so spaces get through.
        if name.isEmpty { return .missing(.name) }
        var numbers: [Double] = []
        for (typed, field) in [(kcal, Field.kcal), (protein, .protein), (carbs, .carbs), (fat, .fat)] {
            switch Self.checkNumber(typed) {
            case .empty: return .missing(field)
            case .refused(let words): return .refused(words, field)
            case .send(let value): numbers.append(value)
            }
        }
        let serving: Double?
        switch Self.checkNumber(servingG) {
        case .empty: serving = nil
        case .refused(let words): return .refused(words, .servingG)
        // `num(f.serving_g) > 0 ? num(f.serving_g) : null`.
        case .send(let value): serving = value > 0 ? value : nil
        }
        let body = ProductEditBody(
            name: JS.trim(name), brand: JS.trim(brand), kcal100g: numbers[0], protein100g: numbers[1], carbs100g: numbers[2],
            fat100g: numbers[3], servingG: serving, servingText: JS.trim(servingText), unit: unit,
            source: p.mine && p.source == "label" ? "label" : "edit"
        )
        let problem = ProductInfo.per100Problem(body.numbers)
        if !problem.isEmpty { return .refused(problem, nil) }
        return .send(body)
    }

    /// WebKit's `validationMessageRangeUnderflowText` for the page's `min="0"`.
    public static let belowZero = "Value must be greater than or equal to 0"

    /// One of the page's `NUMBER_INPUT` fields, `<input type="number" min="0" step="any">`, checked as
    /// Safari checks it (`NumberField`, whose reading of the text this is): text that is not a number,
    /// then nothing typed, then below 0. It has no maximum and no step. A lone comma is the decimal point,
    /// as in every number the app reads. -0 is sent as 0, as `JSON.stringify` writes the page's -0.
    static func checkNumber(_ typed: String) -> WeighInRow.Check {
        let standard = NumberField.fromVisible(Numbers.withPoint(typed))
        if standard.isEmpty { return .empty }
        guard NumberField.isNumber(standard) else { return .refused(NumberField.notANumber) }
        let value = JS.number(standard)
        guard value.isFinite else { return .refused(NumberField.notANumber) }
        if value < 0 { return .refused(belowZero) }
        return .send(value == 0 ? 0 : value)
    }
}

/// What Save my numbers sends: PUT /api/foods/barcode/:code with the product's numbers per 100 g (or ml),
/// as `ProductEdit` in server/barcode-routes.js takes them. The answer is the person's own row
/// (`BarcodeKept`).
public struct ProductEditBody: Encodable, Equatable, Sendable {
    public var name: String
    public var brand: String
    public var kcal100g: Double
    public var protein100g: Double
    public var carbs100g: Double
    public var fat100g: Double
    /// Sent as null when there is none.
    public var servingG: Double?
    public var servingText: String
    public var unit: String
    /// "label" or "edit".
    public var source: String

    public init(
        name: String, brand: String, kcal100g: Double, protein100g: Double, carbs100g: Double, fat100g: Double,
        servingG: Double?, servingText: String, unit: String, source: String
    ) {
        self.name = name
        self.brand = brand
        self.kcal100g = kcal100g
        self.protein100g = protein100g
        self.carbs100g = carbs100g
        self.fat100g = fat100g
        self.servingG = servingG
        self.servingText = servingText
        self.unit = unit
        self.source = source
    }

    /// The request's path: `/api/foods/barcode/${p.barcode}`.
    public static func path(_ barcode: String) -> String { BarcodeScan.lookUpPath(barcode) }

    /// The body as a product, for `ProductInfo.per100Problem`, which the page runs on the body.
    var numbers: Product {
        Product(
            barcode: nil, name: name, brand: brand, kcal100g: kcal100g, protein100g: protein100g, carbs100g: carbs100g,
            fat100g: fat100g, servingG: servingG, servingText: servingText, unit: unit, source: source
        )
    }

    enum CodingKeys: String, CodingKey {
        case name, brand
        case kcal100g = "kcal_100g"
        case protein100g = "protein_100g"
        case carbs100g = "carbs_100g"
        case fat100g = "fat_100g"
        case servingG = "serving_g"
        case servingText = "serving_text"
        case unit, source
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(brand, forKey: .brand)
        try c.encode(kcal100g, forKey: .kcal100g)
        try c.encode(protein100g, forKey: .protein100g)
        try c.encode(carbs100g, forKey: .carbs100g)
        try c.encode(fat100g, forKey: .fat100g)
        try c.encode(servingG, forKey: .servingG)
        try c.encode(servingText, forKey: .servingText)
        try c.encode(unit, forKey: .unit)
        try c.encode(source, forKey: .source)
    }
}

/// The AI's guess at the usual serving of a product with none (`askServingGuess` in public/app.js): POST
/// /api/foods/barcode/:code/serving-guess, asked once as the amount screen opens when
/// `Serving.asksForGuess` says so, and answered with the product (`BarcodeKept`), its guess in
/// `servingGuess` or none. The server holds it to its own daily cap. Any refusal or failure leaves the
/// screen as it was, as on the page.
public enum ServingGuessRequest {
    public static func path(_ barcode: String) -> String { "\(BarcodeScan.lookUpPath(barcode))/serving-guess" }
}
