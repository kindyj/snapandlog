/// The nutrition label: `showLabel`, `viewLabel` and `viewLabelForm` in public/app.js, with their words, as
/// C3 of #31 builds it. The person photographs a package's Nutrition Facts label (and, if they like, its
/// front) for the AI to read (POST /api/foods/label), or types the label in; they check the numbers for one
/// serving in a form, and the food is then on the amount screen. With a barcode the numbers are first kept
/// as the person's own for it (PUT /api/foods/barcode/:code); with none they are used once and kept nowhere.
///
/// The label screen opens three ways (`LabelScreen.Why`), each with the page's words.
public struct LabelScreen: Equatable, Sendable {
    /// What opened the label screen: the page's `showLabel(barcode, from, store, notAsked, noServing)`.
    public enum Why: Equatable, Sendable {
        /// A food with no barcode: "Label" on the Log screen, or "Photograph the label" under the camera
        /// once a code with no product number has been in view (`showLabel(null, from)`).
        case noBarcode
        /// A barcode no food database answered for: a lookup's 404 (a store's own number among them), a
        /// lookup the databases were not asked for (a limit, or an outage), or No on "Is this your food?".
        case notKnown(BarcodeNotKnown)
        /// "Photograph the label" on the amount screen of a product with no serving size known
        /// (`showLabel(p.barcode, "compose", null, false, true)`).
        case noServing(barcode: String)
    }

    public let why: Why

    public init(_ why: Why) {
        self.why = why
    }

    /// The barcode the numbers are kept under, or nil for a food with none.
    public var barcode: String? {
        switch why {
        case .noBarcode: nil
        case .notKnown(let notKnown): notKnown.barcode
        case .noServing(let barcode): barcode
        }
    }

    /// The screen's title: a store's own number's, a barcode's, or a food with none's.
    public var title: String {
        switch why {
        case .noBarcode: "Nutrition label"
        case .notKnown(let notKnown): notKnown.title
        case .noServing: "New product"
        }
    }

    /// What the screen says under its title, a paragraph at a time.
    public var paragraphs: [String] {
        switch why {
        case .noBarcode:
            return [
                "Photograph the Nutrition Facts label and the AI will read the numbers. You check them, then say how much you ate. "
                    + "This food has no barcode, so the numbers are not kept for next time.",
            ]
        case .noServing:
            return [
                "The food database has no serving size for this product. Photograph its nutrition label and the AI will read the numbers "
                    + "and the serving size. You check them, and they are kept for you alone, for the next time you scan it.",
            ]
        case .notKnown(let notKnown):
            if let store = notKnown.store {
                return [
                    store.why,
                    "If the package has a nutrition label, photograph it and the AI will read the numbers, or type them in. "
                        + (store.kind == "weighed"
                            ? "They are kept for you alone, under this barcode. A package with another price has another barcode."
                            : "They are kept for you alone, for the next time you scan this barcode."),
                ]
            }
            let why = notKnown.notAskedBecause == nil
                ? "No food database knows barcode \(notKnown.barcode). "
                : "Barcode \(notKnown.barcode) could not be looked up just now. "
            return [
                why + "Photograph its nutrition label and the AI will read the numbers. "
                    + "You check them, and they are kept for the next time you scan it.",
            ]
        }
    }

    /// What the screen opens saying where it says a failure: the server's words when the food databases
    /// were not asked, as the page leaves `lookUpBarcode`'s error showing. Nil otherwise.
    public var openingError: String? {
        if case .notKnown(let notKnown) = why { return notKnown.notAskedBecause }
        return nil
    }

    /// "No label?" and another way to log the food (`noLabel`, `noLabelNameIt`): for a store's own
    /// number, and when the databases were not asked (`l.store || l.notAsked`).
    public var offersNoLabel: Bool {
        if case .notKnown(let notKnown) = why { return notKnown.offersPhotoInstead }
        return false
    }

    // MARK: The words

    /// The first photo's card.
    public static let labelTitle = "The nutrition label"
    public static let labelHint = "Fill the photo with the label, straight on, so the small print is sharp."
    /// The second photo's card.
    public static let frontTitle = "The front of the package (optional)"
    public static let frontHint = "It tells the AI the product's name."
    /// A card's button with no photo, and its two with one.
    public static let addPhoto = "Add a photo"
    public static let changePhoto = "Change photo"
    public static let remove = "Remove"
    /// The button that sends the photos, and the busy screen's words while it waits.
    public static let read = "Read the label with AI"
    public static let reading = "Reading the label…"
    /// Opens the form empty (`blankLabelForm`), whatever the AI's state.
    public static let typeItIn = "Skip the AI and type the label in myself"
    /// Back to the Log screen, to log the food another way.
    public static let noLabel = "No label? Estimate it from a photo instead"
    /// The same when the barcode was scanned from "Use up what's left" (`l.from === "finish"`): back there.
    public static let noLabelNameIt = "No label? Name the food instead"
    /// What the screen says when the AI found no label and gave no words of its own.
    public static let notALabel = "The AI could not find a nutrition label in that photo. Try another, or type it in."
    /// "Read the label with AI" pressed with no photo of the label: the server's own words for that request
    /// (`LabelRequest` in server/barcode-routes.js), where the page greys the button out.
    public static let needsPhoto = "Add a photo of the nutrition label."
}

/// What "Read the label with AI" sends: POST /api/foods/label with the barcode (left out for a food with
/// none), the label's photo, and the front's or null, each the AI's copy as a data URL (`Photo.forAI`).
public struct LabelRequest: Encodable, Equatable, Sendable {
    public var barcode: String?
    public var label: String
    public var front: String?

    public init(barcode: String?, label: String, front: String?) {
        self.barcode = barcode
        self.label = label
        self.front = front
    }

    public static let path = "/api/foods/label"

    enum CodingKeys: String, CodingKey {
        case barcode, label, front
    }

    /// `barcode: l.barcode ?? undefined`, which `JSON.stringify` leaves out, and `front: l.frontImage`,
    /// written as null when there is none.
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(barcode, forKey: .barcode)
        try c.encode(label, forKey: .label)
        if let front {
            try c.encode(front, forKey: .front)
        } else {
            try c.encodeNil(forKey: .front)
        }
    }
}

/// The answer to `LabelRequest`: `{label, per_100}`. Only the label is used, as the page uses it.
public struct LabelAnswer: Decodable, Equatable, Sendable {
    public let label: LabelRead
}

/// What the AI read from the label (`LabelSchema` in server/analyze.js), held by the server to its bounds:
/// one serving's numbers, as printed.
public struct LabelRead: Codable, Equatable, Sendable {
    /// False when the first photo shows no label the AI could read.
    public var isLabel: Bool
    public var name: String
    public var brand: String
    public var servingText: String
    /// The grams or millilitres in one serving; 0 when the label gives none.
    public var servingAmount: Double
    /// "g" or "ml".
    public var servingUnit: String
    public var calories: Double
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double
    /// The AI's words on anything unclear, missing or assumed.
    public var notes: String

    public init(
        isLabel: Bool, name: String, brand: String, servingText: String, servingAmount: Double, servingUnit: String,
        calories: Double, proteinG: Double, carbsG: Double, fatG: Double, notes: String
    ) {
        self.isLabel = isLabel
        self.name = name
        self.brand = brand
        self.servingText = servingText
        self.servingAmount = servingAmount
        self.servingUnit = servingUnit
        self.calories = calories
        self.proteinG = proteinG
        self.carbsG = carbsG
        self.fatG = fatG
        self.notes = notes
    }

    enum CodingKeys: String, CodingKey {
        case isLabel = "is_label"
        case name, brand
        case servingText = "serving_text"
        case servingAmount = "serving_amount"
        case servingUnit = "serving_unit"
        case calories
        case proteinG = "protein_g"
        case carbsG = "carbs_g"
        case fatG = "fat_g"
        case notes
    }

    /// What the screen says instead of opening the form, or nil when the AI read a label: its notes, or when
    /// it gave none, `LabelScreen.notALabel` (`label.notes || ...`).
    public var refusal: String? {
        guard !isLabel else { return nil }
        return notes.isEmpty ? LabelScreen.notALabel : notes
    }
}

/// "Check the label": the form of `viewLabelForm`, with its words. The AI's read fills it, or it opens
/// empty; the person checks every number against the package, and its button saves the product (with a
/// barcode) or goes on to how much was eaten (with none).
///
/// What the page's browser checks first is checked here, in the same order (the form's required fields from
/// the top, as Safari's interactive validation finds the first that fails), then the page's own checks.
public struct LabelForm: Equatable, Sendable {
    public var name: String
    public var brand: String
    /// "Serving size as printed".
    public var servingText: String
    /// "One serving is", as typed: grams or millilitres.
    public var servingAmount: String
    /// "measured in": "g" or "ml".
    public var servingUnit: String
    /// The four numbers in one serving, as typed.
    public var calories: String
    public var protein: String
    public var carbs: String
    public var fat: String
    /// The AI's notes, said above the form; "" for none.
    public var notes: String
    /// What stopped the last save, said in the form: Safari's words for a field, the page's, or the
    /// server's refusal. Nil when nothing did.
    public var error: String?
    /// The form without its refusal: what a sentence for an empty field watches, so that dropping the
    /// refusal is not taken for typing.
    public var typed: Self {
        var form = self
        form.error = nil
        return form
    }

    /// `blankLabelForm()`: "Skip the AI and type the label in myself".
    public init() {
        name = ""
        brand = ""
        servingText = ""
        servingAmount = ""
        servingUnit = "g"
        calories = ""
        protein = ""
        carbs = ""
        fat = ""
        notes = ""
        error = nil
    }

    /// The form the AI's read opens (`read` in `viewLabel`): its words and numbers as they came, the serving's
    /// amount left empty when the label gives none.
    public init(_ read: LabelRead) {
        name = read.name
        brand = read.brand
        servingText = read.servingText
        servingAmount = read.servingAmount > 0 ? JS.string(read.servingAmount) : ""
        servingUnit = read.servingUnit
        calories = JS.string(read.calories)
        protein = JS.string(read.proteinG)
        carbs = JS.string(read.carbsG)
        fat = JS.string(read.fatG)
        notes = read.notes
        error = nil
    }

    // MARK: The words

    public static let title = "Check the label"
    /// The form's way back to the photos, which keeps them: the page's "‹ Back".
    public static let back = "Back"
    public static let checkLine = "Check every number against the package before you save. The AI can misread small print."
    public static let nameLabel = "Product name"
    public static let namePlaceholder = "e.g. Creamy peanut butter"
    public static let brandLabel = "Brand"
    public static let printedLabel = "Serving size as printed"
    public static let printedPlaceholder = "e.g. 2 tbsp (32g)"
    public static let amountLabel = "One serving is"
    public static let unitLabel = "measured in"
    /// "measured in"'s choices, in the page's order: "Fix the numbers"' own.
    public static let units = ProductEditForm.units
    public static let perServing = "In one serving:"
    public static let kcalLabel = "kcal"
    public static let proteinLabel = "Protein g"
    public static let carbsLabel = "Carbs g"
    public static let fatLabel = "Fat g"
    public static let saving = "Saving…"

    /// The button: it saves the product under its barcode, or with none goes on to how much was eaten.
    public static func save(barcode: String?) -> String {
        barcode == nil ? "Next: how much you ate" : "Save this product"
    }

    // MARK: The button

    /// The fields that take the cursor when a check stops on them, from the top of the form.
    public enum Field: Hashable, Sendable {
        case name, servingAmount, calories, protein, carbs, fat
    }

    /// What the button does.
    public enum Check: Equatable, Sendable {
        /// A required field is empty: nothing is sent, and the cursor goes to it, as Safari does.
        case missing(Field)
        /// Not sent, for this reason, said in the form. The cursor goes to the field when the reason is one
        /// field's (Safari's words); the page's own, about the numbers together, name none.
        case refused(String, Field?)
        /// With a barcode: keep these numbers as the person's own for it (PUT /api/foods/barcode/:code).
        case save(ProductEditBody)
        /// With none: on to how much was eaten, with this food, saved nowhere.
        case food(Product)
    }

    /// What is said when `check` answers `.missing(field)`.
    public static func words(missing field: Field, unit: String) -> String {
        switch field {
        case .name: MissingField.name
        case .servingAmount: MissingField.servingSize(unit: unit)
        case .calories: MissingField.calories
        case .protein: MissingField.protein
        case .carbs: MissingField.carbs
        case .fat: MissingField.fat
        }
    }

    /// Safari's checks of the form, field by field from the top (the name, then the five numbers), then the
    /// page's `save` in `viewLabelForm`: a serving's amount above 0, the numbers per 100 g (or ml) from the
    /// serving's, and for a food with no barcode, whose numbers never reach the server's checks, what those
    /// would refuse (`productProblem`), then `per100Problem`.
    public func check(barcode: String?) -> Check {
        // `required` on the name: only an empty field is missing, so spaces get through.
        if name.isEmpty { return .missing(.name) }
        var numbers: [Double] = []
        let typed = [(servingAmount, Field.servingAmount), (calories, .calories), (protein, .protein), (carbs, .carbs), (fat, .fat)]
        for (text, field) in typed {
            switch ProductEditForm.checkNumber(text) {
            case .empty: return .missing(field)
            case .refused(let words): return .refused(words, field)
            case .send(let value): numbers.append(value)
            }
        }
        let amount = numbers[0]
        guard amount > 0 else {
            return .refused(
                "Enter the \(servingUnit == "ml" ? "millilitres" : "grams") in one serving. "
                    + "If the label gives none, divide the package's net weight by the number of servings.",
                nil
            )
        }
        let scale = 100 / amount
        let body = ProductEditBody(
            name: JS.trim(name), brand: JS.trim(brand), kcal100g: Numbers.round1(numbers[1] * scale),
            protein100g: Numbers.round1(numbers[2] * scale), carbs100g: Numbers.round1(numbers[3] * scale),
            fat100g: Numbers.round1(numbers[4] * scale), servingG: amount, servingText: JS.trim(servingText), unit: servingUnit,
            source: "label"
        )
        let problem = barcode == nil ? ProductInfo.productProblem(body.numbers) : ""
        let found = problem.isEmpty ? ProductInfo.per100Problem(body.numbers) : problem
        if !found.isEmpty { return .refused(found, nil) }
        guard barcode != nil else { return .food(Self.food(body)) }
        return .save(body)
    }

    /// The food a label with no barcode makes: `{ ...body, barcode: null, mine: true }`.
    static func food(_ body: ProductEditBody) -> Product {
        Product(
            barcode: nil, name: body.name, brand: body.brand, kcal100g: body.kcal100g, protein100g: body.protein100g,
            carbs100g: body.carbs100g, fat100g: body.fat100g, servingG: body.servingG, servingText: body.servingText,
            unit: body.unit, source: body.source, mine: true
        )
    }
}
