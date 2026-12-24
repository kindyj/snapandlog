/// The line under Today's "N left" for someone whose calorie goal is worked out from their weight:
/// `planLine` in public/app.js and the two places `viewToday` puts it, in the page's words.
public enum PlanLine {
    /// Shown while the plan is on and the day has no calculated goal, as no weight has been logged.
    public static let needsWeight = "Log a weight to get your calculated goal. Until then this is your fixed goal."

    /// The line for a day, or nil when there is none: the plan is off, or the day has not loaded (`answer`
    /// is nil). `planStartDay` and `pacePct` are the account's; `number` writes a whole number of calories
    /// as the phone does, for the page's `toLocaleString`.
    public static func text(
        day answer: DayAnswer?, planStartDay: String?, pacePct: Double?, number: (Int) -> String
    ) -> String? {
        guard let answer else { return nil }
        if let plan = answer.plan { return text(plan, pacePct: pacePct, number: number) }
        return (planStartDay ?? "").isEmpty ? nil : needsWeight
    }

    /// `planLine(plan)`: where a calculated goal came from. With no pace the page writes 0.
    static func text(_ plan: DayPlan, pacePct: Double?, number: (Int) -> String) -> String {
        let burn = "You burn about \(number(plan.tdee)) a day at \(JS.string(plan.weightLb)) lb"
        if plan.reachedGoal { return "\(burn). You are at your goal weight, so the goal is to hold it." }
        if plan.deficit == 0 { return "\(burn). The goal is to hold your weight." }
        var pace = "\(burn); \(number(plan.deficit)) under that loses \(JS.string(Numbers.round2(pacePct ?? 0)))% a week."
        if GoalForm.isFasterThanAdvised(pacePct) { pace += " \(GoalForm.paceFasterThanAdvised)" }
        // Off the goal-weight line: calories are given back when under it, and cut when over it.
        if plan.adjustment != 0 {
            let off = JS.string(abs(Numbers.round1((plan.goalWeightLb ?? 0) - plan.weightLb)))
            let kcal = number(abs(plan.adjustment))
            pace += plan.adjustment > 0
                ? " You are \(off) lb under your goal weight for today, so \(kcal) is added back."
                : " You are \(off) lb over your goal weight for today, so \(kcal) more is cut to catch up."
        }
        return plan.floored ? "\(pace) The goal is held at the \(number(plan.calorieGoal)) minimum." : pace
    }
}
