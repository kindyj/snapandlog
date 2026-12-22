/// The arithmetic of Today's summary card: `viewToday` and `proteinLine` in public/app.js. Each
/// number here is what the page shows before `toLocaleString` writes it for people, which the app
/// does with the phone's own settings.
public struct DaySummary: Equatable, Sendable {
    /// The day's foods added up (`totals`), not rounded.
    public let eaten: Nutrients
    /// `data?.calorie_goal ?? state.user.calorie_goal`: the day's goal, or the account's while the day
    /// has not loaded.
    public let goal: Int

    /// The day's meals against `goal`. With no answer yet the page adds up no meals.
    public init(meals: [Meal], goal: Int) {
        eaten = Nutrients.totals(meals.flatMap(\.items))
        self.goal = goal
    }

    /// `goal - t.calories`: what is left, below 0 when over.
    public var left: Double { Double(goal) - eaten.calories }

    /// `left < 0`: the bar and the line are drawn in the warning colour.
    public var isOver: Bool { left < 0 }

    /// `round(t.calories)`: the big number.
    public var calories: Double { Numbers.round(eaten.calories) }

    /// How much of the bar is filled, from 0 to 1: `Math.min(100, (t.calories / goal) * 100)` percent.
    public var barFraction: Double { DaySummary.fraction(eaten.calories, of: Double(goal)) }

    /// The number of "N left" (`round(left)`) or, when over, of "N over" (`round(-left)`). As in the
    /// page, a day 0.4 under says "0 left" and one 0.4 over says "0 over".
    public var leftOrOver: Double { isOver ? Numbers.round(-left) : Numbers.round(left) }

    /// `round(t.protein_g)`, `round(t.carbs_g)` and `round(t.fat_g)`: the three under the bar.
    public var protein: Double { Numbers.round(eaten.proteinG) }
    public var carbs: Double { Numbers.round(eaten.carbsG) }
    public var fat: Double { Numbers.round(eaten.fatG) }

    /// The protein line, when the day has a protein goal (`protein_goal_g`); nil otherwise.
    public func proteinLine(goal proteinGoal: Int?) -> ProteinLine? {
        proteinGoal.map { ProteinLine(eaten: eaten.proteinG, goal: $0) }
    }

    /// `proteinLine(eaten, goal)`: a slim bar and "N g protein left of G g", or "N g protein over your
    /// G g goal".
    public struct ProteinLine: Equatable, Sendable {
        public let eaten: Double
        public let goal: Int

        /// `goal - round(eaten)`.
        public var left: Double { Double(goal) - Numbers.round(eaten) }
        public var isOver: Bool { left < 0 }
        /// The number of "N g protein left" or, when over, of "N g protein over".
        public var leftOrOver: Double { isOver ? -left : left }
        /// `Math.min(100, (eaten / goal) * 100)` percent, from 0 to 1.
        public var barFraction: Double { DaySummary.fraction(eaten, of: Double(goal)) }
    }

    /// `Math.min(100, part / whole * 100)` as a fraction of 1, for a bar's width. The page's CSS takes
    /// a negative width as none, so it is 0 here; a goal of 0 fills the bar (part / 0 is Infinity),
    /// and an empty day on one (0 / 0 is NaN, a width CSS ignores, so the block is full) does too.
    static func fraction(_ part: Double, of whole: Double) -> Double {
        let percent = part / whole * 100
        if percent.isNaN { return 1 }
        return max(0, min(100, percent)) / 100
    }
}

/// The day Today shows.
public enum TodayDay {
    /// Which day to show when the app comes back to the screen. One left on today follows the clock:
    /// back on a later day, it shows the new today. One left on another day stays on it.
    public static func onReturn(shown: String, todayBefore: String, todayNow: String) -> String {
        shown == todayBefore ? todayNow : shown
    }

    /// `dayLabel(day)` for the two days it names in words, "Today" and "Yesterday"; nil for any other,
    /// which the page writes with the browser's settings (weekday, month and day, all short) and the
    /// app with the phone's.
    public static func name(of day: String, today: String) -> String? {
        if day == today { return "Today" }
        if day == Days.shiftDay(today, -1) { return "Yesterday" }
        return nil
    }
}

/// What of the account a day's answer is worked out from: the fixed goal, the calculated plan and the
/// protein goal. The server puts them into the day (`calorie_goal`, `plan`, `protein_goal_g`), and Today
/// draws the day beside the account (`PlanLine`), so the two must be of the same goals.
public struct DayGoals: Equatable, Sendable {
    private let calorieGoal: Int
    private let sex: String?
    private let birthDate: String?
    private let heightIn: Double?
    private let activity: Double?
    private let pacePct: Double?
    private let goalWeightLb: Double?
    private let proteinGoalG: Int?
    private let goalDay: String?
    private let planStartDay: String?

    public init(_ user: User) {
        calorieGoal = user.calorieGoal
        sex = user.sex
        birthDate = user.birthDate
        heightIn = user.heightIn
        activity = user.activity
        pacePct = user.pacePct
        goalWeightLb = user.goalWeightLb
        proteinGoalG = user.proteinGoalG
        goalDay = user.goalDay
        planStartDay = user.planStartDay
    }
}

/// A day's answer as Today keeps it, with the account's goals when it was asked for. Once the account has
/// other goals, saved in Settings or found changed elsewhere, the day is not shown until it has been asked
/// for again, as the page forgets its day on a save (`state.dayData = null`).
public struct DayHeld: Sendable {
    private let answer: DayAnswer
    private let goals: DayGoals?

    public init(_ answer: DayAnswer, askedWith goals: DayGoals?) {
        self.answer = answer
        self.goals = goals
    }

    /// The day, or nil when it was asked for with other goals than `goals`, the account's now.
    public func answer(for goals: DayGoals?) -> DayAnswer? {
        self.goals == goals ? answer : nil
    }
}

/// Whether the meals Today shows may be out of date since the app last came back to the foreground,
/// and the meal tapped meanwhile, which opens once they are not (docs/ios.md, "Today and the meal
/// editor").
///
/// Each return to the foreground makes the day shown out of date until a load asked for after it is
/// answered. A load asked for before a later return does not make it fresh, so Today loads again: two
/// quick returns end in two loads, and a tap waiting through both opens after the second. A waiting
/// tap opens its meal once, and only if the person is still on Today when the answer comes.
public struct TodayFreshness: Equatable, Sendable {
    /// How many times the app has come back to the foreground.
    public private(set) var returns = 0
    /// `returns` when the last load answered for the day shown was asked for.
    public private(set) var freshSince = 0
    /// The meal tapped while the day was out of date; nil when none waits.
    public private(set) var waiting: Int?

    public init() {}

    /// No return since the last load answered was asked for.
    public var isFresh: Bool { freshSince >= returns }

    /// What a load of the day keeps when it is asked for, and gives back to `answered`.
    public var asked: Int { returns }

    /// The app came back to the foreground: the day shown is out of date until it is loaded again.
    public mutating func cameBack() {
        returns += 1
    }

    /// A meal's card tapped. True: open it now. False: it waits for the day to be loaded again, and
    /// the screen asks for it. The last tap is the one that waits.
    public mutating func tapped(_ meal: Int) -> Bool {
        if isFresh {
            waiting = nil
            return true
        }
        waiting = meal
        return false
    }

    /// What Today does once the day shown is answered.
    public enum Next: Equatable, Sendable {
        case nothing
        /// The answer was asked for before a later return: ask again.
        case loadAgain
        /// The meal that waited, to open on the answer just come.
        case open(Int)
    }

    /// The day shown was answered, for a load asked for at `asked`. `onToday` is false when another
    /// screen covers Today (the Log screen, the editor) or another tab is shown.
    public mutating func answered(asked: Int, onToday: Bool) -> Next {
        freshSince = max(freshSince, asked)
        guard isFresh else { return .loadAgain }
        guard let meal = waiting else { return .nothing }
        waiting = nil
        return onToday ? .open(meal) : .nothing
    }

    /// The tap no longer applies: the load failed, another day was shown, or "Log a food" was pressed.
    public mutating func forgetTap() {
        waiting = nil
    }
}

extension DayAnswer {
    /// `STORAGE_FULL_NOTICE`: what Today says to everyone but an admin while the whole database is full,
    /// before they photograph a meal it cannot save.
    public static let storageFullNotice =
        "Snap and Log has run out of storage space, so new meals, weigh-ins and barcodes cannot be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."

    /// `data?.storage_full && !data?.storage_warning`: an admin is told by `storageWarning` instead.
    public var showsStorageFullNotice: Bool {
        storageFull && (storageWarning ?? "").isEmpty
    }
}
