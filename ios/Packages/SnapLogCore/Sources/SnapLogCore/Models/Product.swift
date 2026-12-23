/// A packaged food as the server sends it: `productOut` in server/barcode-routes.js, the `product` of
/// `GET /api/foods/barcode/:code` (or its `question`, for a store's own number), and of the PUT,
/// `POST …/keep` and `POST …/serving-guess` on the same address. The numbers are per 100 g, or per
/// 100 ml when `unit` is "ml"; `servingG` is then millilitres too.
///
/// The text fields that name a kind (`unit`, `source`, `origin`, `storeBarcode`) are kept as the
/// server's strings, as the page compares them, so a value a later server adds decodes and is
/// treated as the page treats it.
public struct Product: Codable, Equatable, Sendable {
    /// As `displayBarcode` in server/barcode.js writes it: 8 digits for an EAN-8, 13 for the rest, 14
    /// for a GTIN-14. The server always sends one; nil is a food with no barcode, which the app builds
    /// itself from a checked label and never sends as a product (issue #207).
    public var barcode: String?
    /// "" when the database gave none (`ProductInfo.productName` says "Unnamed product" then).
    public var name: String
    public var brand: String
    public var kcal100g: Double
    public var protein100g: Double
    public var carbs100g: Double
    public var fat100g: Double
    /// One serving in grams (millilitres for "ml"), or nil when the record has none.
    public var servingG: Double?
    /// The serving as printed, such as "3 cookies (34 g)"; "" when none.
    public var servingText: String
    /// "g" or "ml".
    public var unit: String
    /// Whose numbers: "off" (Open Food Facts), "usda", "label" (read from a label) or "edit" (a
    /// person's correction).
    public var source: String
    /// The food database a person's own numbers began as, "off" or "usda" (issue #120); left out of
    /// the JSON when none.
    public var origin: String?
    /// Whether the row is this person's own.
    public var mine: Bool
    /// For a store's own number (issue #99): "weighed" or "store". Left out for a product's own number.
    public var storeBarcode: String?
    /// The AI has been asked for a serving for this person (issue #213), so the app does not ask
    /// again. The server sends `guess_asked: true` then, and nothing otherwise.
    public var guessAsked: Bool
    /// The AI's guess at a serving, for this person only; nil when it was not asked or had no answer.
    public var servingGuess: ServingGuess?
    /// On another person's label: the row, which a report of it names (`LabelReport`). Left out otherwise.
    public var labelID: Int?
    /// This person has reported that label. The server sends it beside `label_id`, and nothing otherwise.
    public var reported: Bool

    public init(
        barcode: String?, name: String, brand: String = "", kcal100g: Double, protein100g: Double, carbs100g: Double,
        fat100g: Double, servingG: Double?, servingText: String, unit: String, source: String, origin: String? = nil,
        mine: Bool = false, storeBarcode: String? = nil, guessAsked: Bool = false, servingGuess: ServingGuess? = nil,
        labelID: Int? = nil, reported: Bool = false
    ) {
        self.barcode = barcode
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
        self.origin = origin
        self.mine = mine
        self.storeBarcode = storeBarcode
        self.guessAsked = guessAsked
        self.servingGuess = servingGuess
        self.labelID = labelID
        self.reported = reported
    }

    enum CodingKeys: String, CodingKey {
        case barcode, name, brand
        case kcal100g = "kcal_100g"
        case protein100g = "protein_100g"
        case carbs100g = "carbs_100g"
        case fat100g = "fat_100g"
        case servingG = "serving_g"
        case servingText = "serving_text"
        case unit, source, origin, mine
        case storeBarcode = "store_barcode"
        case guessAsked = "guess_asked"
        case servingGuess = "serving_guess"
        case labelID = "label_id"
        case reported
    }

    /// The fields `productFields` always sends are required. Those it leaves out when they have no
    /// value are optional, and a missing `mine`, `guess_asked` or `reported` is false, as the page reads them.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        barcode = try c.decodeIfPresent(String.self, forKey: .barcode)
        name = try c.decode(String.self, forKey: .name)
        brand = try c.decode(String.self, forKey: .brand)
        kcal100g = try c.decode(Double.self, forKey: .kcal100g)
        protein100g = try c.decode(Double.self, forKey: .protein100g)
        carbs100g = try c.decode(Double.self, forKey: .carbs100g)
        fat100g = try c.decode(Double.self, forKey: .fat100g)
        servingG = try c.decodeIfPresent(Double.self, forKey: .servingG)
        servingText = try c.decode(String.self, forKey: .servingText)
        unit = try c.decode(String.self, forKey: .unit)
        source = try c.decode(String.self, forKey: .source)
        origin = try c.decodeIfPresent(String.self, forKey: .origin)
        mine = try c.decodeIfPresent(Bool.self, forKey: .mine) ?? false
        storeBarcode = try c.decodeIfPresent(String.self, forKey: .storeBarcode)
        guessAsked = try c.decodeIfPresent(Bool.self, forKey: .guessAsked) ?? false
        servingGuess = try c.decodeIfPresent(ServingGuess.self, forKey: .servingGuess)
        labelID = try c.decodeIfPresent(Int.self, forKey: .labelID)
        reported = try c.decodeIfPresent(Bool.self, forKey: .reported) ?? false
    }

    /// The server's shape: `serving_g` as null when there is none, `origin` and `store_barcode` left
    /// out when there is none, and `serving_guess` (a guess, or null) only beside `guess_asked`, and
    /// `reported` only beside `label_id`.
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(barcode, forKey: .barcode)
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
        try c.encodeIfPresent(origin, forKey: .origin)
        try c.encode(mine, forKey: .mine)
        try c.encodeIfPresent(storeBarcode, forKey: .storeBarcode)
        if guessAsked {
            try c.encode(true, forKey: .guessAsked)
            try c.encode(servingGuess, forKey: .servingGuess)
        }
        if let labelID {
            try c.encode(labelID, forKey: .labelID)
            try c.encode(reported, forKey: .reported)
        }
    }
}

/// The AI's guess at one serving of a product (issue #213): `guessFor` in server/barcode-routes.js.
public struct ServingGuess: Codable, Equatable, Sendable {
    public var servingG: Double
    /// "" when the AI gave no text.
    public var servingText: String

    public init(servingG: Double, servingText: String) {
        self.servingG = servingG
        self.servingText = servingText
    }

    enum CodingKeys: String, CodingKey {
        case servingG = "serving_g"
        case servingText = "serving_text"
    }
}
