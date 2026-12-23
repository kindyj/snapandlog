/// The bodies of the calorie goal card's two saves (Settings, `viewSettings` in public/app.js); each is
/// answered with the account (`UserAnswer`). DELETE /api/plan, which ends a plan, takes no body.

/// PUT /api/me: `{ calorie_goal }`, the fixed goal (`registerPlanWeight` in server/plan-weight-routes.js).
/// The number is sent as the field gave it, as the page's `Number(f.calorie_goal)` does; the server takes
/// a whole number from 500 to 10,000.
public struct CalorieGoalBody: Encodable, Equatable, Sendable {
    public let calorieGoal: Double

    public init(calorieGoal: Double) {
        self.calorieGoal = calorieGoal
    }

    enum CodingKeys: String, CodingKey {
        case calorieGoal = "calorie_goal"
    }
}

/// PUT /api/plan: the calculated plan (`Plan` in server/plan-weight-routes.js), as the page's `save`
/// sends it: either a pace or a day to reach the goal weight by, never both, and the goal weight as
/// `null` when none is given.
public struct PlanBody: Encodable, Equatable, Sendable {
    /// `pace_pct`, the percent of body weight to lose a week; or `goal_day`, from which the server works
    /// the pace out.
    public enum Pace: Equatable, Sendable {
        case percent(Double)
        case goalDay(String)
    }

    public let sex: String
    /// The year alone: the app never asks for the date, and the server keeps none.
    public let birthYear: Int
    public let heightIn: Double
    public let activity: Double
    public let pace: Pace
    public let goalWeightLb: Double?
    public let startDay: String

    public init(sex: String, birthYear: Int, heightIn: Double, activity: Double, pace: Pace, goalWeightLb: Double?, startDay: String) {
        self.sex = sex
        self.birthYear = birthYear
        self.heightIn = heightIn
        self.activity = activity
        self.pace = pace
        self.goalWeightLb = goalWeightLb
        self.startDay = startDay
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(sex, forKey: .sex)
        try container.encode(birthYear, forKey: .birthYear)
        try container.encode(heightIn, forKey: .heightIn)
        try container.encode(activity, forKey: .activity)
        switch pace {
        case .percent(let pct): try container.encode(pct, forKey: .pacePct)
        case .goalDay(let day): try container.encode(day, forKey: .goalDay)
        }
        // `null`, as the page sends it, not left out: the server reads either as no goal weight.
        if let goalWeightLb {
            try container.encode(goalWeightLb, forKey: .goalWeightLb)
        } else {
            try container.encodeNil(forKey: .goalWeightLb)
        }
        try container.encode(startDay, forKey: .startDay)
    }

    enum CodingKeys: String, CodingKey {
        case sex, activity
        case birthYear = "birth_year"
        case heightIn = "height_in"
        case pacePct = "pace_pct"
        case goalDay = "goal_day"
        case goalWeightLb = "goal_weight_lb"
        case startDay = "start_day"
    }
}
