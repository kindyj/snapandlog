/// The weight log as the Weight screen shows it: the answer of GET /api/weights?today=<day> in
/// server/plan-weight-routes.js, read as `loadWeights` in public/app.js reads it. Each key is named in `CodingKeys` as
/// the server spells it; the decoder has no key strategy (docs/ios.md).
public struct WeightsAnswer: Decodable, Equatable, Sendable {
    /// The newest 365 weigh-ins, newest first, each with its 7-day average and the goal line's weight.
    public let weights: [WeighIn]
    /// How many weigh-ins there are in all: `log.weigh_ins ?? log.weights.length`, so a server from
    /// before the count says how many it sent.
    public let weighIns: Int
    /// The 7-day average and the goal line on the day asked for; nil with no weigh-in.
    public let summary: WeightSummary?
    /// The road to the goal on the day asked for (`log.road ?? null`); nil with no weigh-in, and nil when
    /// this version of the app cannot read the one sent (`roadUnreadable`).
    public let road: Road?
    /// The server sent a road this version of the app cannot read, such as one with a row `kind` or a
    /// `state` a later server added. The road is read on its own, so the weigh-ins, the chart and the
    /// editor behind Edit still show; the road's card says it cannot be shown (`RoadCard.unreadable`).
    public let roadUnreadable: Bool
    /// The waist size the person gave and the weight it fitted at (`state.waist`); nil with none.
    public let waist: WaistPair?
    /// The same for a shirt size (`state.shirt`).
    public let shirt: ShirtPair?
    /// The person's special dates, by day (`log.special_dates ?? []`).
    public let specialDates: [SpecialDate]

    public init(
        weights: [WeighIn], weighIns: Int, summary: WeightSummary?, road: Road? = nil, roadUnreadable: Bool = false,
        waist: WaistPair? = nil, shirt: ShirtPair? = nil, specialDates: [SpecialDate] = []
    ) {
        self.weights = weights
        self.weighIns = weighIns
        self.summary = summary
        self.road = road
        self.roadUnreadable = roadUnreadable
        self.waist = waist
        self.shirt = shirt
        self.specialDates = specialDates
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        weights = try container.decode([WeighIn].self, forKey: .weights)
        weighIns = try container.decodeIfPresent(Int.self, forKey: .weighIns) ?? weights.count
        summary = try container.decodeIfPresent(WeightSummary.self, forKey: .summary)
        // A road this version cannot read is kept apart from the rest: the screen says so in the road's
        // card instead of failing to load the weigh-ins too.
        if container.contains(.road), try !container.decodeNil(forKey: .road) {
            do {
                road = try container.decode(Road.self, forKey: .road)
                roadUnreadable = false
            } catch is DecodingError {
                road = nil
                roadUnreadable = true
            }
        } else {
            road = nil
            roadUnreadable = false
        }
        waist = try container.decodeIfPresent(WaistPair.self, forKey: .waist)
        shirt = try container.decodeIfPresent(ShirtPair.self, forKey: .shirt)
        specialDates = try container.decodeIfPresent([SpecialDate].self, forKey: .specialDates) ?? []
    }

    enum CodingKeys: String, CodingKey {
        case weights, summary, road, waist, shirt
        case weighIns = "weigh_ins"
        case specialDates = "special_dates"
    }
}

/// A waist size and the weight it fitted at, with what the server works out from them:
/// `waistProjection` in server/plan.js. The editor behind Edit shows it (`sizeEntry("waist")`).
public struct WaistPair: Decodable, Equatable, Sendable {
    /// The waist size on the pants that fitted, in inches.
    public let waistIn: Double
    /// What the person weighed when they fitted.
    public let weightLb: Double
    /// The waist the 7-day average points to, to a tenth of an inch; nil with no 7-day average.
    public let nowIn: Double?
    /// How many smaller sizes come before the goal weight (`sizes.length`). The page says only whether
    /// there are none; the sizes themselves are rows of the road.
    public let smallerSizes: Int

    public init(waistIn: Double, weightLb: Double, nowIn: Double?, smallerSizes: Int) {
        self.waistIn = waistIn
        self.weightLb = weightLb
        self.nowIn = nowIn
        self.smallerSizes = smallerSizes
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        waistIn = try container.decode(Double.self, forKey: .waistIn)
        weightLb = try container.decode(Double.self, forKey: .weightLb)
        nowIn = try container.decodeIfPresent(Double.self, forKey: .nowIn)
        smallerSizes = try container.nestedUnkeyedContainer(forKey: .sizes).count ?? 0
    }

    enum CodingKeys: String, CodingKey {
        case sizes
        case waistIn = "waist_in"
        case weightLb = "weight_lb"
        case nowIn = "now_in"
    }
}

/// A shirt size and the weight it fitted at: `shirtProjection` in server/plan.js.
public struct ShirtPair: Decodable, Equatable, Sendable {
    /// One of `SizeForm.shirtSizes`, such as "XL".
    public let size: String
    public let weightLb: Double
    /// How many smaller sizes come before the goal weight (`sizes.length`).
    public let smallerSizes: Int

    public init(size: String, weightLb: Double, smallerSizes: Int) {
        self.size = size
        self.weightLb = weightLb
        self.smallerSizes = smallerSizes
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        size = try container.decode(String.self, forKey: .size)
        weightLb = try container.decode(Double.self, forKey: .weightLb)
        smallerSizes = try container.nestedUnkeyedContainer(forKey: .sizes).count ?? 0
    }

    enum CodingKeys: String, CodingKey {
        case size, sizes
        case weightLb = "weight_lb"
    }
}

/// One of the person's special dates (#109): `special_dates` in GET /api/weights, and
/// `special_date` in the answers of POST and PUT /api/special-dates.
public struct SpecialDate: Decodable, Equatable, Sendable, Identifiable {
    public let id: Int
    /// The name as the server keeps it: what was typed, cleaned by `cleanDateName` in server/app-helpers.js
    /// (one line, at most 60 characters). The person's own text: shown verbatim, never as markup.
    public let name: String
    /// "YYYY-MM-DD": from 2000, or from 1900 for one that repeats every year (a birthday with its year).
    public let day: String
    /// It comes every year on its month and day.
    public let yearly: Bool

    public init(id: Int, name: String, day: String, yearly: Bool) {
        self.id = id
        self.name = name
        self.day = day
        self.yearly = yearly
    }
}

/// The body of POST /api/special-dates and PUT /api/special-dates/<id>: `{ name: df.name, day: df.day,
/// yearly: df.yearly }` in `dateFormView`, the name as typed (the server cleans it).
public struct SpecialDateBody: Encodable, Equatable, Sendable {
    public let name: String
    public let day: String
    public let yearly: Bool

    public init(name: String, day: String, yearly: Bool) {
        self.name = name
        self.day = day
        self.yearly = yearly
    }

    enum CodingKeys: String, CodingKey {
        case name, day, yearly
    }
}

/// The body of PUT /api/waist or PUT /api/shirt: `SIZE_CARDS[key].body(form)` in public/app.js.
public enum SizeBody: Encodable, Equatable, Sendable {
    /// `{ waist_in, weight_lb }`.
    case waist(waistIn: Double, weightLb: Double)
    /// `{ size, weight_lb }`.
    case shirt(size: String, weightLb: Double)

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .waist(let waistIn, let weightLb):
            try container.encode(waistIn, forKey: .waistIn)
            try container.encode(weightLb, forKey: .weightLb)
        case .shirt(let size, let weightLb):
            try container.encode(size, forKey: .size)
            try container.encode(weightLb, forKey: .weightLb)
        }
    }

    enum CodingKeys: String, CodingKey {
        case size
        case waistIn = "waist_in"
        case weightLb = "weight_lb"
    }
}

/// One weigh-in with what the server works out beside it: `weightReport` in server/plan.js.
public struct WeighIn: Decodable, Equatable, Sendable, Identifiable {
    /// The phone's local date it was logged for, "YYYY-MM-DD". A row saved before #79 can hold a day
    /// that is not on the calendar, such as "9999-99-99"; it is shown and can be deleted.
    public let day: String
    public let weightLb: Double
    /// The mean of the weigh-ins in the 7 days ending on this one's day, to one decimal place.
    public let avgLb: Double
    /// Where the plan's goal line is on this day, to one decimal place; nil with no plan, or before it.
    public let goalLb: Double?

    public var id: String { day }

    public init(day: String, weightLb: Double, avgLb: Double, goalLb: Double?) {
        self.day = day
        self.weightLb = weightLb
        self.avgLb = avgLb
        self.goalLb = goalLb
    }

    enum CodingKeys: String, CodingKey {
        case day
        case weightLb = "weight_lb"
        case avgLb = "avg_lb"
        case goalLb = "goal_lb"
    }
}

/// The day asked for (`?today=`): its 7-day average and, with a plan, the goal line's weight and how far
/// the person has come since the plan began.
public struct WeightSummary: Decodable, Equatable, Sendable {
    public let day: String
    public let avgLb: Double
    public let goalLb: Double?
    /// The weight the plan began at; nil with no plan, or on a day before it.
    public let startLb: Double?
    public let lostLb: Double?
    /// Days since the plan began.
    public let days: Int?

    public init(day: String, avgLb: Double, goalLb: Double?, startLb: Double? = nil, lostLb: Double? = nil, days: Int? = nil) {
        self.day = day
        self.avgLb = avgLb
        self.goalLb = goalLb
        self.startLb = startLb
        self.lostLb = lostLb
        self.days = days
    }

    enum CodingKeys: String, CodingKey {
        case day, days
        case avgLb = "avg_lb"
        case goalLb = "goal_lb"
        case startLb = "start_lb"
        case lostLb = "lost_lb"
    }
}

/// The body of PUT /api/weights/<day>: `{ weight_lb: Number(form.weight) }` in `logRow`. The server
/// takes a number from 20 to 1500; `WeighInRow.check` holds the field to that before it is sent.
public struct WeighInBody: Encodable, Equatable, Sendable {
    public let weightLb: Double

    public init(weightLb: Double) {
        self.weightLb = weightLb
    }

    enum CodingKeys: String, CodingKey {
        case weightLb = "weight_lb"
    }
}
