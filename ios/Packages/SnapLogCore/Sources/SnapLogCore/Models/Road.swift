/// The road to the goal: `road` in the answer of GET /api/weights?today=<day>, worked out by
/// `roadToGoal` in server/plan.js from the phone's day. The app only draws it, as the page does
/// (`leadCard`, `roadBar` and `roadCard` in public/app.js; `RoadLead`, `RoadBar` and `RoadCard` here).
/// Each key is named in `CodingKeys` as the server spells it.
public struct Road: Decodable, Equatable, Sendable {
    /// Where the person stands against their goal weight.
    public enum State: String, Decodable, Equatable, Sendable {
        /// A goal weight below the start, and the 7-day average still above it.
        case losing
        /// The 7-day average at or under the goal weight.
        case reached
        /// No plan, or a plan with no goal weight: the server's "none".
        case noGoal = "none"
        /// A goal weight above the weight the plan started at.
        case gaining
    }

    public let state: State
    /// Today's 7-day average, to a tenth of a pound.
    public let avgLb: Double
    /// The weight the plan started at; nil with no plan.
    public let startLb: Double?
    /// The goal weight; nil with no plan or none given.
    public let goalLb: Double?
    /// The average less the goal weight while losing; nil otherwise.
    public let toGoLb: Double?
    /// The bar from the start weight to the goal weight; nil unless losing or reached.
    public let bar: Bar?
    /// Every row, in the order the screen shows them: those passed, now, those ahead, the goal weight.
    public let rows: [Row]

    public init(state: State, avgLb: Double, startLb: Double? = nil, goalLb: Double? = nil, toGoLb: Double? = nil, bar: Bar? = nil, rows: [Row] = []) {
        self.state = state
        self.avgLb = avgLb
        self.startLb = startLb
        self.goalLb = goalLb
        self.toGoLb = toGoLb
        self.bar = bar
        self.rows = rows
    }

    enum CodingKeys: String, CodingKey {
        case state, bar, rows
        case avgLb = "avg_lb"
        case startLb = "start_lb"
        case goalLb = "goal_lb"
        case toGoLb = "to_go_lb"
    }

    /// The start-to-goal bar, as fractions of the way from 0 (the start) to 1 (the goal weight).
    public struct Bar: Decodable, Equatable, Sendable {
        /// Where the 7-day average is.
        public let at: Double
        /// A tick at each 10 lb mark and size between the two ends, heaviest first.
        public let ticks: [Tick]

        public init(at: Double, ticks: [Tick]) {
            self.at = at
            self.ticks = ticks
        }
    }

    public struct Tick: Decodable, Equatable, Sendable {
        public let weightLb: Double
        public let at: Double
        public let reached: Bool
        /// The first one not reached: the next milestone.
        public let next: Bool

        public init(weightLb: Double, at: Double, reached: Bool, next: Bool) {
            self.weightLb = weightLb
            self.at = at
            self.reached = reached
            self.next = next
        }

        enum CodingKeys: String, CodingKey {
            case at, reached, next
            case weightLb = "weight_lb"
        }
    }

    /// One row of the road.
    public struct Row: Decodable, Equatable, Sendable {
        public enum Kind: String, Decodable, Equatable, Sendable {
            /// The plan's first day and its 7-day average.
            case start
            /// Today's 7-day average.
            case now
            /// A 10 lb mark.
            case mark
            /// A smaller pants size.
            case waist
            /// A smaller shirt size.
            case shirt
            /// One of the person's special dates.
            case date
            /// The goal weight, always the last row.
            case goal
        }

        public let kind: Kind
        /// The row's weight; nil for a date the goal line has no weight for.
        public let weightLb: Double?
        /// The day the row shows, "YYYY-MM-DD"; nil for a weight with no day.
        public let day: String?
        public let reached: Bool
        /// Reached or gone by: folded into one line above now.
        public let passed: Bool
        /// The first weight after now: the short-term goal. The server leaves the key out of every other row.
        public let next: Bool
        /// A waist row's size in inches.
        public let waistIn: Double?
        /// A shirt row's size, such as "XL".
        public let size: String?
        /// A date row's name, as the person typed it.
        public let name: String?
        /// A date row that comes every year. The server sends the key on date rows only.
        public let yearly: Bool

        public init(
            kind: Kind, weightLb: Double? = nil, day: String? = nil, reached: Bool = false, passed: Bool = false, next: Bool = false,
            waistIn: Double? = nil, size: String? = nil, name: String? = nil, yearly: Bool = false
        ) {
            self.kind = kind
            self.weightLb = weightLb
            self.day = day
            self.reached = reached
            self.passed = passed
            self.next = next
            self.waistIn = waistIn
            self.size = size
            self.name = name
            self.yearly = yearly
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            kind = try container.decode(Kind.self, forKey: .kind)
            weightLb = try container.decodeIfPresent(Double.self, forKey: .weightLb)
            day = try container.decodeIfPresent(String.self, forKey: .day)
            reached = try container.decode(Bool.self, forKey: .reached)
            passed = try container.decode(Bool.self, forKey: .passed)
            next = try container.decodeIfPresent(Bool.self, forKey: .next) ?? false
            waistIn = try container.decodeIfPresent(Double.self, forKey: .waistIn)
            size = try container.decodeIfPresent(String.self, forKey: .size)
            name = try container.decodeIfPresent(String.self, forKey: .name)
            yearly = try container.decodeIfPresent(Bool.self, forKey: .yearly) ?? false
        }

        enum CodingKeys: String, CodingKey {
            case kind, day, reached, passed, next, size, name, yearly
            case weightLb = "weight_lb"
            case waistIn = "waist_in"
        }
    }
}
