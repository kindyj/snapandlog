import Foundation

/// The answer of GET /api/foods/barcode/:code: `{product}`, or for a store's own number that a food
/// database knows, `{question, offer}`: the database's product, asked about, and the id of the offer
/// that Yes sends back (`POST /api/foods/barcode/:code/keep`).
public enum BarcodeAnswer: Decodable, Equatable, Sendable {
    case product(Product)
    case question(Product, offer: String)

    private enum CodingKeys: String, CodingKey {
        case product, question, offer
    }

    /// `found.question` is looked at first, as `lookUpBarcode` does; an answer with neither is not one.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let question = try c.decodeIfPresent(Product.self, forKey: .question) {
            self = .question(question, offer: try c.decode(String.self, forKey: .offer))
        } else {
            self = .product(try c.decode(Product.self, forKey: .product))
        }
    }
}

/// Where a lookup leads: `lookUpBarcode` in public/app.js.
public enum BarcodeOutcome: Equatable, Sendable {
    /// The product screen, "Scanned food".
    case product(Product)
    /// "Is this your food?": a store's own number that a food database knows.
    case question(Product, offer: String)
    /// The screen for a barcode no food database answered for: the page's label screen.
    case notKnown(BarcodeNotKnown)

    public init(_ answer: BarcodeAnswer) {
        switch answer {
        case .product(let product): self = .product(product)
        case .question(let product, let offer): self = .question(product, offer: offer)
        }
    }

    /// A refusal of the lookup of `code`. A 404 is the usual "nobody knows it", with the server's reason
    /// for a store's own number; one marked `label` (a limit, or the databases not answering) means the
    /// databases were not asked. Nil for any other: it is shown on the scan screen in the server's words
    /// (`APIError.message(for:)`), as the page throws it there.
    public init?(code: String, refusal: APIError) {
        if refusal.status == 404 {
            let store = refusal.storeBarcode.map { BarcodeNotKnown.Store(kind: $0, why: refusal.message) }
            self = .notKnown(BarcodeNotKnown(barcode: code, store: store, notAskedBecause: nil))
        } else if refusal.label {
            self = .notKnown(BarcodeNotKnown(barcode: code, store: nil, notAskedBecause: refusal.message))
        } else {
            return nil
        }
    }
}

/// A barcode no food database answered for: `showLabel(code, from, store, notAsked)` and the top of
/// `viewLabel`, with the page's words.
public struct BarcodeNotKnown: Equatable, Sendable {
    /// For a store's own number: its kind, "weighed" or "store", and the server's words for why no food
    /// database can know it.
    public struct Store: Equatable, Sendable {
        public let kind: String
        public let why: String

        public init(kind: String, why: String) {
            self.kind = kind
            self.why = why
        }
    }

    /// The code as it was looked up.
    public let barcode: String
    public let store: Store?
    /// The server's words when the food databases were not asked at all (a limit, or an outage): the page
    /// shows them as the screen's error. Nil when they were asked.
    public let notAskedBecause: String?

    public init(barcode: String, store: Store?, notAskedBecause: String?) {
        self.barcode = barcode
        self.store = store
        self.notAskedBecause = notAskedBecause
    }

    /// The screen's title.
    public var title: String { store == nil ? "New product" : "The store's own barcode" }

    /// The first thing the screen says: why the barcode has no numbers.
    public var opening: String {
        if let store { return store.why }
        return notAskedBecause == nil
            ? "No food database knows barcode \(barcode)."
            : "Barcode \(barcode) could not be looked up just now."
    }

    /// The page's link "No label? Estimate it from a photo instead", back to the Log screen: offered
    /// for a store's own number, and when the databases were not asked.
    public var offersPhotoInstead: Bool { store != nil || notAskedBecause != nil }

    /// `notAskedBecause` as the screen says it until the app reads labels (C3): without the server's
    /// clause telling the person to photograph the nutrition label, which points at a screen the app does
    /// not have yet, as `BarcodeScan.noProductNote` leaves out the notes' clause. Words without the clause
    /// are as they come.
    public var notAskedLine: String? {
        notAskedBecause.map(Self.withoutLabelClause)
    }

    /// The server's limit words (`label: true`) without "photograph the nutrition label instead", as it
    /// ends them or opens their second sentence: "Wait a minute, or photograph the nutrition label
    /// instead." is "Wait a minute.", and "Photograph the nutrition label instead, or try again in a few
    /// minutes." is "Try again in a few minutes."
    static func withoutLabelClause(_ words: String) -> String {
        for (clause, end) in [(", or photograph the nutrition label instead.", "."), (" Photograph the nutrition label instead.", "")]
        where words.hasSuffix(clause) {
            return String(words.dropLast(clause.count)) + end
        }
        return words.replacingOccurrences(of: " Photograph the nutrition label instead, or try ", with: " Try ")
    }

    /// "No, it is something else" on "Is this your food?": the label screen for the question's barcode, as
    /// a store's own number, with the page's reason (`no` in `viewQuestion`).
    public static func notTheirs(_ p: Product) -> BarcodeNotKnown {
        BarcodeNotKnown(barcode: p.barcode ?? "", store: Store(kind: p.storeBarcode ?? "", why: BarcodeScreens.notTheirs), notAskedBecause: nil)
    }
}

/// "Yes, that is what I have" on "Is this your food?": POST /api/foods/barcode/:code/keep with the id of
/// the answer shown (`yes` in `viewQuestion`), so that only that answer is kept as the person's own.
public struct BarcodeKeep: Encodable, Equatable, Sendable {
    public let offer: String

    public init(offer: String) {
        self.offer = offer
    }

    /// The request's path: the question's barcode written by `encodeURIComponent`.
    public static func path(_ barcode: String) -> String {
        "\(BarcodeScan.lookUpPath(barcode))/keep"
    }
}

/// The answer to Yes: the person's own copy of the product (`mine: true`), which the amount screen then
/// shows (`showProduct(product)`).
public struct BarcodeKept: Decodable, Equatable, Sendable {
    public let product: Product
}

/// The words of the screens a lookup leads to: the top of `viewProduct`, `viewQuestion`, and what
/// stands in for the label screen until C3.
public enum BarcodeScreens {
    /// `viewQuestion`'s buttons, and the line under them.
    public static let yes = "Yes, that is what I have"
    public static let no = "No, it is something else"
    public static let yesKeeps = "Yes keeps these numbers for you alone, for the next time you scan this barcode."
    /// Why No opens the label screen: the first thing it says.
    public static let notTheirs =
        "This barcode is a store's own number, and another store can use the same number for a different food. So the food database's answer is for someone else's food."

    /// Under a barcode nobody knows until the app reads labels (C3).
    public static let labelNotYet =
        "Reading a nutrition label is not in the app yet. Meanwhile you can log it by typing the numbers."

    /// `viewQuestion`'s line above the database's answer.
    public static let questionLine =
        "This barcode is a store's own number, and another store can use the same number for a different food. Check the name against your package."

    /// "Open Food Facts lists barcode 00125307 as:", above the product asked about.
    public static func listsAs(_ p: Product) -> String {
        "\(ProductInfo.sourceText(p)) lists barcode \(p.barcode ?? "") as:"
    }

    /// "Numbers from Open Food Facts.", under the product's name.
    public static func numbersFrom(_ p: Product) -> String {
        "Numbers from \(ProductInfo.sourceText(p))."
    }

    /// The line under it for numbers another person read from a label, which nobody has checked.
    public static func uncheckedLine(_ p: Product) -> String? {
        p.source == "label" && !p.mine ? "Nobody has checked these. Compare them with your package before you trust them." : nil
    }

    /// The last line of the product's card.
    public static func barcodeLine(_ p: Product) -> String {
        if let barcode = p.barcode, !barcode.isEmpty { return "Barcode \(barcode)" }
        return "It has no barcode, so these numbers are used once and not kept."
    }
}
