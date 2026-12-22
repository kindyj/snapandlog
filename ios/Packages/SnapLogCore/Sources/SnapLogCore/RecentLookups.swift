import Foundation

/// What the server says about a food looked up on "Use up what's left", and the person's recent lookups:
/// the answers of the /api/foods/lookup and /api/foods/lookups routes in server/meal-routes.js, and the
/// "recent lookups" block of public/app.js (`withLookupOnTop`, `lookupsMatching`, `usedWhen`,
/// `changeLookups`, `loadLookups`) with its card's words.

/// A saved lookup as the list shows it (`entryOut` in server/lookups.js).
public struct SavedLookup: Decodable, Equatable, Identifiable, Sendable {
    public let id: Int
    /// What was typed when the AI was asked.
    public let text: String
    /// When it was last used, as the server writes a time (`toISOString()`).
    public let usedAt: String
    /// A meal was saved from it.
    public let logged: Bool

    public init(id: Int, text: String, usedAt: String, logged: Bool) {
        self.id = id
        self.text = text
        self.usedAt = usedAt
        self.logged = logged
    }

    enum CodingKeys: String, CodingKey {
        case id, text, logged
        case usedAt = "used_at"
    }

    /// "Used today", "Used yesterday" or "Used on Mon, Dec 1" (`usedWhen`), with "before" for a time that
    /// cannot be read. `dayName` names a local date as Today does (the page's `dayLabel`).
    public func usedLine(in timeZone: TimeZone = .current, dayName: (String) -> String) -> String {
        guard let date = AIAllowance.time(usedAt) else { return "Used before" }
        let name = dayName(Days.localDay(date, in: timeZone))
        return "Used " + (name == "Today" || name == "Yesterday" ? name.lowercased() : "on \(name)")
    }

    /// After that line when a meal was saved from it.
    public static let loggedWord = "✓ logged"
    /// The row's buttons, and what each is called aloud (the text itself is the first one's word).
    public static let askWord = "Ask again"
    public static let removeWord = "Remove"
    public var useLabel: String { "Use \(text)" }
    public var askLabel: String { "Ask the AI again about \(text)" }
    public var removeLabel: String { "Remove \(text)" }
}

/// GET /api/foods/lookups: the person's saved lookups, newest first, and how many are kept.
public struct LookupsAnswer: Decodable, Equatable, Sendable {
    public let lookups: [SavedLookup]
    public let max: Int
}

/// A food as the AI looked it up (`fitLookup` in server/analyze.js): the numbers in 100 g of one food, or of
/// the blend of several, which are then listed apart in `foods` with their starting shares.
public struct LookupFood: Decodable, Equatable, Sendable {
    public let isFood: Bool
    public let name: String
    public let title: String
    public let kcal: Double
    public let protein: Double
    public let carbs: Double
    public let fat: Double
    public let unitPlural: String
    public let unitG: Double
    public let notes: String
    public let foods: [Part]

    public struct Part: Decodable, Equatable, Sendable {
        public let name: String
        public let kcal: Double
        public let protein: Double
        public let carbs: Double
        public let fat: Double
        public let unitPlural: String
        public let unitG: Double
        public let share: Double

        enum CodingKeys: String, CodingKey {
            case name, share
            case kcal = "kcal_per_100g"
            case protein = "protein_per_100g"
            case carbs = "carbs_per_100g"
            case fat = "fat_per_100g"
            case unitPlural = "unit_plural"
            case unitG = "unit_g"
        }
    }

    enum CodingKeys: String, CodingKey {
        case name, title, notes, foods
        case isFood = "is_food"
        case kcal = "kcal_per_100g"
        case protein = "protein_per_100g"
        case carbs = "carbs_per_100g"
        case fat = "fat_per_100g"
        case unitPlural = "unit_plural"
        case unitG = "unit_g"
    }
}

/// What a lookup, a saved lookup used again, and "Ask again" answer. `saved` is the entry as the list shows
/// it, nil when nothing was saved; `reused` says no AI was asked.
public struct LookupAnswer: Decodable, Equatable, Sendable {
    public let food: LookupFood
    public let saved: SavedLookup?
    public let reused: Bool
}

/// The addresses, and the lookup's body.
public enum FoodLookup {
    public static let listPath = "/api/foods/lookups"
    /// `{ food }`, as typed: the server trims it, and answers text that matches a saved lookup from that.
    public static func lookUp(_ food: String) throws -> APIRequest { try .post("/api/foods/lookup", json: Asked(food: food)) }
    public static func use(_ id: Int) -> APIRequest { .post("\(listPath)/\(id)/use") }
    public static func ask(_ id: Int) -> APIRequest { .post("\(listPath)/\(id)/ask") }
    public static func remove(_ id: Int) -> APIRequest { .delete("\(listPath)/\(id)") }

    private struct Asked: Encodable {
        let food: String
    }
}

/// The "Recent lookups" card: the list, from loading to loaded, and what is typed in its search.
public struct RecentLookups: Equatable, Sendable {
    /// The list, or nil while it is not there (`f.lookups`: null while loading, false when it would not load).
    public private(set) var list: [SavedLookup]?
    /// It could not be loaded: the screen works without it.
    public private(set) var failed = false
    /// How many the server keeps; 0 until it has said.
    public private(set) var max = 0
    /// Counts the changes made here, so that a load asked for before one is asked again (`f.listChanges`).
    public private(set) var changes = 0
    /// The search as typed.
    public var filter = ""

    public init() {}

    /// Whether the list is still to be loaded.
    public var isLoading: Bool { list == nil && !failed }

    /// The server's list, asked for when `changes` was `asked`. False when the list has changed since, and
    /// must be asked for again.
    public mutating func loaded(_ answer: LookupsAnswer, asked: Int) -> Bool {
        guard asked == changes else { return false }
        list = answer.lookups
        max = answer.max
        failed = false
        return true
    }

    /// The list would not load: said, unless there is one.
    public mutating func loadFailed() {
        if list == nil { failed = true }
    }

    /// `withLookupOnTop`: an entry new or used again goes first, and any past `max` go.
    mutating func putOnTop(_ entry: SavedLookup) {
        let most = max
        change { list in
            let moved = [entry] + list.filter { $0.id != entry.id }
            return most > 0 ? Array(moved.prefix(most)) : moved
        }
    }

    /// An entry removed, here or elsewhere, leaves the list.
    mutating func remove(_ id: Int) {
        change { $0.filter { $0.id != id } }
    }

    private mutating func change(_ edit: ([SavedLookup]) -> [SavedLookup]) {
        changes += 1
        if let now = list { list = edit(now) }
    }

    /// The search shows with more than five lookups.
    public var offersSearch: Bool { (list?.count ?? 0) > 5 }

    /// `lookupsMatching`: those whose text holds every word typed, case ignored.
    public var shown: [SavedLookup] {
        let words = JS.words(JS.toLowerCase(filter))
        return (list ?? []).filter { entry in
            let text = JS.toLowerCase(entry.text)
            return words.allSatisfy { JS.includes(text, $0) }
        }
    }

    /// What is said in the list's place, or nil when lookups are shown.
    public var note: String? {
        guard let list else { return failed ? "Could not load your recent lookups." : "Loading…" }
        if list.isEmpty { return "Foods you look up with the AI are kept here, so the same food again uses no AI." }
        return shown.isEmpty ? "No recent lookup matches that." : nil
    }

    public static let title = "Recent lookups"
    /// The search's name and the words in it; it takes as many characters as the search for a meal
    /// (`AgainList.limited`).
    public static let findLabel = "Find a recent lookup"
    public static let findPrompt = "Find a lookup"
}
