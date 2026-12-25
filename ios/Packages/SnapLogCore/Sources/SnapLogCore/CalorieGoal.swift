import Foundation

/// The calorie goal card in Settings (A9 of #31): the goal part of `viewSettings` in public/app.js, with
/// `planFormFrom`, `ACTIVITY_LEVELS`, `PACES`, `suggestedGoalWeights` and the card's `save`, and their
/// words. The goal is a number the person chooses (PUT /api/me), or worked out from their weight (the
/// calculated plan, PUT /api/plan). What the page's browser checks before the page sends anything is
/// checked here, field by field in the form's order (`check`), so the app refuses what the website
/// refuses and sends what it sends.
///
/// Numbers are held as typed and read when used, as the page reads its fields' values; a field the
/// server filled in starts as the page writes that number (`JS.string`).
public struct GoalForm: Equatable, Sendable {
    /// "Daily calorie goal": a number the person chooses, or one worked out from their weight.
    public enum Mode: String, Hashable, Sendable, CaseIterable {
        case fixed, plan

        public var words: String {
            switch self {
            case .fixed: "A number I choose"
            case .plan: "Worked out from my weight"
            }
        }
    }

    /// A choice of "Pace": a percent of body weight to lose a week, or "Reach my goal weight by a date",
    /// which is no pace: the server works the pace out from the goal weight and that day.
    public enum Pace: Hashable, Sendable {
        case percent(Double)
        case byDate
    }

    public var mode: Mode
    /// "Calories a day", as typed.
    public var calorieGoal: String
    /// "", "male" or "female".
    public var sex: String
    /// "Birth year", as typed.
    public var birthYear: String
    /// "Height (ft)" and "and inches", as typed.
    public var feet: String
    public var inches: String
    /// The activity factor held, which is what is sent. The menu shows the level it is, or the first when
    /// it is none of them (`shownActivity`), as a browser shows a `<select>` with no option selected.
    public var activity: Double
    /// The pace held, sent as it is; the menu shows `shownPace`.
    public var pace: Pace
    /// "Goal weight (lb)", as typed.
    public var goalWeight: String
    /// "Reach my goal weight by": "YYYY-MM-DD", or "".
    public var goalDay: String
    /// "Plan starts": "YYYY-MM-DD".
    public var startDay: String

    /// `planFormFrom(u)`: the form as the account has it, with `today`, the phone's date, as the start of
    /// a plan not yet made. The answers kept from a plan that was turned off fill the plan's fields.
    public init(user: User, today: String) {
        mode = user.planStartDay.isTruthy ? .plan : .fixed
        calorieGoal = String(user.calorieGoal)
        sex = user.sex ?? ""
        birthYear = user.birthYear.map { String($0) } ?? ""
        // `u.height_in ? Math.floor(u.height_in / 12) : ""`, and `round1(u.height_in % 12)`: a height of
        // 71.96 in is 5 ft and 12 in, which the inches field's maximum then refuses.
        if let height = user.heightIn, height != 0, !height.isNaN {
            feet = JS.string((height / 12).rounded(.down))
            inches = JS.string(Numbers.round1(height.truncatingRemainder(dividingBy: 12)))
        } else {
            feet = ""
            inches = ""
        }
        activity = user.activity ?? 1.375
        pace = user.goalDay.isTruthy ? .byDate : .percent(user.pacePct ?? 0.5)
        goalWeight = user.goalWeightLb.map { JS.string($0) } ?? ""
        goalDay = user.goalDay ?? ""
        startDay = user.planStartDay ?? today
    }

    /// The form Weight's "Set a goal weight" opens (`openGoalWeight`): the account's, on the calculated
    /// plan, where the goal weight is.
    public static func atGoalWeight(_ user: User, today: String) -> GoalForm {
        var form = GoalForm(user: user, today: today)
        form.mode = .plan
        return form
    }

    // MARK: The words

    public static let heading = "Daily calorie goal"
    public static let calorieLabel = "Calories a day"
    public static let planIntro = "The goal is what you burn in a day, less what it takes to lose weight at the pace you pick. "
        + "It follows your 7-day average weight, so log your weight on the Weight tab. For adults only."
    /// The method behind the goal (`tdee` in server/plan.js), and the paper it comes from, a link.
    public static let equationLine = "What you burn is estimated with the Mifflin-St Jeor equation, from your weight, height, age and sex, times a factor for your activity."
    public static let equationSource = "Source: Mifflin and others, American Journal of Clinical Nutrition, 1990"
    public static let equationLink = URL(string: "https://pubmed.ncbi.nlm.nih.gov/2305711/")!
    /// From "The app is not medical advice" in the terms (docs/legal/terms-of-use.md).
    public static let doctorLine = "This is not medical advice: talk to a doctor or dietitian before you change how you eat, above all if you are pregnant or breastfeeding, "
        + "have or have had an eating disorder, have diabetes or another condition that food affects, or take a medicine that diet affects."
    public static let sexLabel = "Sex"
    /// The sex field's choices: "Choose…", which is none, then the two the server takes.
    public static let sexes: [(value: String, words: String)] = [("", "Choose…"), ("male", "Male"), ("female", "Female")]
    public static let birthYearLabel = "Birth year"
    public static let feetLabel = "Height (ft)"
    public static let inchesLabel = "and inches"
    public static let activityLabel = "Activity"
    /// `ACTIVITY_LEVELS`: the factor the server multiplies the calories burned at rest by, and its words.
    public static let activityLevels: [(value: Double, words: String)] = [
        (1.2, "Little or no exercise"),
        (1.375, "Light: 1 to 3 days a week"),
        (1.55, "Moderate: 3 to 5 days a week"),
        (1.725, "Hard: 6 or 7 days a week"),
        (1.9, "Very hard, or a physical job"),
    ]
    public static let paceLabel = "Pace"
    /// `PACES`.
    public static let paces: [(value: Pace, words: String)] = [
        (.percent(0), "Hold my weight"),
        (.percent(0.25), "Lose 0.25% a week (slow)"),
        (.percent(0.5), "Lose 0.5% a week"),
        (.percent(0.75), "Lose 0.75% a week"),
        (.percent(1), "Lose 1% a week (fast)"),
        (.byDate, "Reach my goal weight by a date"),
    ]
    public static let goalDayLabel = "Reach my goal weight by"
    /// Under the day to reach the goal weight by, until the plan with that day is saved.
    public static let paceWorkedOut = "The pace is worked out when you save, from your weight when the plan starts. Above 1% a week, it says so."
    /// Said beside a pace above 1% of body weight a week (the page's `PACE_WARNING`).
    public static let paceFasterThanAdvised = "That is faster than usually advised."
    public static let startDayLabel = "Plan starts"
    public static let save = "Save goal"

    /// The goal weight's label: required by a date, optional with a pace.
    public var goalWeightLabel: String { byDate ? "Goal weight (lb)" : "Goal weight (lb, optional)" }

    // MARK: What the menus show

    public var byDate: Bool { pace == .byDate }

    /// The sex the menu shows: the one held, or "Choose…" for any value that is not a choice.
    public var shownSex: String {
        Self.sexes.contains { $0.value == sex } ? sex : ""
    }

    /// The level the activity menu shows (`String(f.activity) === String(value)`): the one held, or the
    /// first, "Little or no exercise", for a factor that is none of them (saved through the API, say),
    /// which is still what is sent until another level is chosen.
    public var shownActivity: Double {
        Self.activityLevels.first { $0.value == activity }?.value ?? Self.activityLevels[0].value
    }

    /// The pace the menu shows: the one held, or the first, "Hold my weight", for a percent that is none
    /// of them, which is still what is sent until another pace is chosen.
    public var shownPace: Pace {
        Self.paces.contains { $0.value == pace } ? pace : Self.paces[0].value
    }

    /// The line under "Reach my goal weight by", or nil with a pace: once the plan with this day, start and
    /// goal weight is saved, the pace the server worked out ("That works out to losing 0.5% of your weight
    /// a week."), else `paceWorkedOut`. The page works it out in either mode and draws it only in the plan's.
    public func paceLine(user: User) -> String? {
        guard byDate else { return nil }
        let saved = user.planStartDay.isTruthy && user.goalDay == goalDay && user.planStartDay == startDay
            && JS.number(NumberField.pageValue(goalWeight)) == user.goalWeightLb
        guard saved else { return Self.paceWorkedOut }
        let works = "That works out to losing \(JS.string(Numbers.round2(user.pacePct ?? 0)))% of your weight a week."
        return Self.isFasterThanAdvised(user.pacePct) ? "\(works) \(Self.paceFasterThanAdvised)" : works
    }

    /// Above 1% a week, with the same 1e-9 slack as the server's `paceAboveAdvised`.
    static func isFasterThanAdvised(_ pacePct: Double?) -> Bool { (pacePct ?? 0) > 1 + 1e-9 }

    // MARK: Suggested goal weights

    /// The goal weights offered for the sex and height in the form (issue #24), as they are typed.
    public var suggestions: [GoalWeightSuggestion] {
        Self.suggestedGoalWeights(sex: sex, heightIn: suggestionHeight)
    }

    /// `Number(f.feet) * 12 + Number(f.inches || 0)`, from the fields' values as the page reads them.
    var suggestionHeight: Double {
        let inchesValue = NumberField.pageValue(inches)
        return JS.number(NumberField.pageValue(feet)) * 12 + (inchesValue.isEmpty ? 0 : JS.number(inchesValue))
    }

    public static let suggestionsHint = "Suggested goal weights for your height. Tap one to use it."
    public static let suggestionsNote = "These are the most muscle a man of your height can carry (Martin Berkhan's formula), "
        + "at three levels of leanness. Without years of lifting, you would be lighter than this at the same leanness."

    /// `LB_PER_KG`.
    static let lbPerKg = 2.20462
    /// `LEAN_LEVELS`: the body-fat levels to suggest a goal weight at, leanest first.
    static let leanLevels = [5, 10, 15]

    /// `suggestedGoalWeights(sex, heightIn)`: from Martin Berkhan's formula for the most muscle a man can
    /// carry, height in cm less 100 is his weight in kg at 5% body fat, and each 5 points of body fat above
    /// that adds 5% of that weight. None for a woman, whom the formula says nothing of, nor for a height
    /// outside 36 to 96 in, nor when the leanest is under 20 lb.
    public static func suggestedGoalWeights(sex: String, heightIn: Double) -> [GoalWeightSuggestion] {
        guard sex == "male", heightIn >= 36, heightIn <= 96 else { return [] }
        let leanestLb = (heightIn * 2.54 - 100) * lbPerKg
        if leanestLb < 20 { return [] }
        return leanLevels.map { fat in
            GoalWeightSuggestion(fat: fat, lb: JS.round(leanestLb * (1 + Double(fat - 5) / 100)))
        }
    }

    /// One tapped: it fills the goal weight (`f.goal_weight_lb = w.lb`).
    public mutating func pick(_ suggestion: GoalWeightSuggestion) {
        goalWeight = JS.string(suggestion.lb)
    }

    // MARK: Saving

    /// The fields, in the form's order.
    public enum Field: Hashable, Sendable {
        case calorieGoal, sex, birthYear, feet, inches, goalDay, goalWeight, startDay
    }

    /// What Save does.
    public enum Check: Equatable, Sendable {
        /// A required field is empty: nothing is sent, and the app takes the person to it (the cursor to
        /// a number; the calendar opened for a day), as a browser does for the first empty `required`
        /// field and as the app does for every one.
        case missing(Field)
        /// Not sent, for this reason, said on the card; the cursor goes to the field, if it takes one.
        case refused(String, Field)
        /// Sent as this body.
        case send(GoalBody)
    }

    /// What is said when `check` answers `.missing(field)`.
    public static func words(missing field: Field) -> String {
        switch field {
        case .calorieGoal: MissingField.calorieGoal
        // Never missing: "Choose…" is refused in WebKit's words.
        case .sex: SizeForm.selectMissing
        case .birthYear: MissingField.birthYear
        case .feet: MissingField.feet
        case .inches: MissingField.inches
        case .goalDay: MissingField.goalDay
        case .goalWeight: MissingField.goalWeight
        case .startDay: MissingField.startDay
        }
    }

    /// "Calories a day": `min="500" max="10000" step="1"`.
    static let calorieField = NumberField(minimum: 500, maximum: 10000, step: 1)
    /// "Birth year": `min="1900" step="1"`, and `max` the year of the phone's date. 1900 is the server's
    /// first year.
    static func birthYearField(today: String) -> NumberField {
        NumberField(minimum: 1900, maximum: Double(today.prefix(4)) ?? 2100, step: 1)
    }
    /// "Height (ft)": `min="3" max="7" step="1"`.
    static let feetField = NumberField(minimum: 3, maximum: 7, step: 1)
    /// "and inches": `min="0" max="11.9" step="0.1"`.
    static let inchesField = NumberField(minimum: 0, maximum: 11.9, step: 0.1)

    /// What Safari checks of the page's form before `save` runs, every field shown in the form's order,
    /// the first that fails being the one said:
    /// - a number I choose: "Calories a day" (`required`, 500 to 10,000, whole);
    /// - worked out from my weight: "Sex" (a `required` choice, refused on "Choose…" in WebKit's words),
    ///   "Birth year" (`required`, 1900 to this year, whole), "Height (ft)" (`required`, 3 to 7, whole), "and inches"
    ///   (`required`, 0 to 11.9, in tenths), then with a date "Reach my goal weight by" (`required`, `min`
    ///   the plan's start), the goal weight (20 to 1,500 in tenths, `required` only with a date), and
    ///   "Plan starts" (`required`). Activity and Pace always hold a choice.
    ///
    /// `today` is the phone's date, whose year is the birth year's `max`. The goal day's `min` is the start day as the
    /// form holds it now. On the page it is the start day as last drawn, and the page does not draw the
    /// form again when the start day changes: there, a day before a start day just moved past it goes to
    /// the server, which refuses it in its own words.
    public func check(today: String) -> Check {
        switch mode {
        case .fixed:
            switch Self.calorieField.check(calorieGoal) {
            case .empty: return .missing(.calorieGoal)
            case .refused(let why): return .refused(why, .calorieGoal)
            case .send(let value): return .send(.fixed(CalorieGoalBody(calorieGoal: value)))
            }
        case .plan:
            if shownSex.isEmpty { return .refused(SizeForm.selectMissing, .sex) }
            let birthYearValue: Double
            switch Self.birthYearField(today: today).check(birthYear) {
            case .empty: return .missing(.birthYear)
            case .refused(let why): return .refused(why, .birthYear)
            case .send(let value): birthYearValue = value
            }
            let feetValue: Double
            switch Self.feetField.check(feet) {
            case .empty: return .missing(.feet)
            case .refused(let why): return .refused(why, .feet)
            case .send(let value): feetValue = value
            }
            let inchesValue: Double
            switch Self.inchesField.check(inches) {
            case .empty: return .missing(.inches)
            case .refused(let why): return .refused(why, .inches)
            case .send(let value): inchesValue = value
            }
            if byDate {
                if goalDay.isEmpty { return .missing(.goalDay) }
                if !startDay.isEmpty, WeighInRow.isAfter(startDay, goalDay) {
                    return .refused("Value must be greater than or equal to \(startDay)", .goalDay)
                }
            }
            let goalWeightLb: Double?
            switch NumberField.weight.check(goalWeight) {
            case .empty:
                if byDate { return .missing(.goalWeight) }
                goalWeightLb = nil
            case .refused(let why): return .refused(why, .goalWeight)
            case .send(let value): goalWeightLb = value
            }
            if startDay.isEmpty { return .missing(.startDay) }
            let sentPace: PlanBody.Pace
            switch pace {
            case .byDate: sentPace = .goalDay(goalDay)
            case .percent(let pct): sentPace = .percent(pct)
            }
            return .send(.plan(PlanBody(
                sex: sex, birthYear: Int(birthYearValue), heightIn: feetValue * 12 + inchesValue, activity: activity,
                pace: sentPace, goalWeightLb: goalWeightLb, startDay: startDay
            )))
        }
    }

    // MARK: The pickers' days

    /// The first and last days of "Reach my goal weight by" and "Plan starts": those the server takes
    /// (`Day`). The page's fields have no limits but the goal day's `min`.
    public static let firstDay = "2000-01-01"
    public static let lastDay = "2100-12-31"

    /// The first day "Reach my goal weight by" offers: the plan's start, as the page's `min`.
    public var firstGoalDay: String {
        startDay.isEmpty || WeighInRow.isAfter(Self.firstDay, startDay) ? Self.firstDay : startDay
    }

    /// The day a date field with none opens on: today, or the field's first day if today is before it.
    public func openingDay(_ field: Field, today: String) -> String {
        let first = field == .goalDay ? firstGoalDay : Self.firstDay
        return WeighInRow.isAfter(first, today) ? first : today
    }

    /// What opening a date field's calendar does to the field. A calendar always has a day chosen, and a
    /// tap on the chosen day changes nothing, so an empty goal day or start takes the day its calendar
    /// opens on (`openingDay`): closing it then has picked that day.
    public mutating func opened(_ field: Field, today: String) {
        switch field {
        case .goalDay where goalDay.isEmpty: goalDay = openingDay(.goalDay, today: today)
        case .startDay where startDay.isEmpty: startDay = openingDay(.startDay, today: today)
        default: break
        }
    }

    /// The day a date field's picker shows: the field's, or while it is empty the day it opens on.
    public func shownDay(_ field: Field, today: String) -> String {
        let day = field == .goalDay ? goalDay : startDay
        return day.isEmpty ? openingDay(field, today: today) : day
    }
}

/// What Save sends: PUT /api/me for a number chosen, PUT /api/plan for a plan.
public enum GoalBody: Equatable, Sendable {
    /// PUT /api/me; then, while a plan is on (`plan_start_day` in its answer), DELETE /api/plan.
    case fixed(CalorieGoalBody)
    case plan(PlanBody)

    /// Whether the account in PUT /api/me's answer still has a plan to end with DELETE /api/plan
    /// (`if (state.user.plan_start_day)`).
    public static func endsAPlan(_ answered: User) -> Bool {
        answered.planStartDay.isTruthy
    }
}

/// One goal weight offered: `{ fat, lb }`, shown as "180 lb" over "10% body fat".
public struct GoalWeightSuggestion: Equatable, Sendable {
    /// The body-fat level, in percent.
    public let fat: Int
    /// The weight in pounds, a whole number.
    public let lb: Double

    public init(fat: Int, lb: Double) {
        self.fat = fat
        self.lb = lb
    }

    public var weightWords: String { "\(JS.string(lb)) lb" }
    public var fatWords: String { "\(fat)% body fat" }
}

extension NumberField {
    /// What the page's number field gives as its `value` for what is typed: WebKit's sanitized value, the
    /// text made standard as Safari makes it (`fromVisible`), or "" when that is not a number. The app's
    /// lone comma is its decimal point first, as in `check`.
    static func pageValue(_ typed: String) -> String {
        let standard = fromVisible(Numbers.withPoint(typed))
        guard isNumber(standard), JS.number(standard).isFinite else { return "" }
        return standard
    }
}

extension Optional where Wrapped == String {
    /// JavaScript's truthiness of a string that may be null: neither null nor "".
    var isTruthy: Bool {
        if case .some(let text) = self { return !text.isEmpty }
        return false
    }
}
