/// The answers of the calorie goal card's routes (A9 of #31): PUT /api/me, PUT /api/plan and DELETE
/// /api/plan, printed on 2026-12-19 by `createApp` from server/app.js at commit b633982, run in memory on
/// 127.0.0.1 with the AI stubbed, as test/app-token.test.js runs it, and asked as the app asks
/// (`Snaplog-App-Version: 1.0`, and the bearer token): three accounts signed up with a password (Sam,
/// Pat, Kim), Kim's weigh-ins logged with PUT /api/weights/:day. Nothing changed since
/// but the birth year, which took the birth date's place on 2026-12-22, here and in every other account,
/// and `pace_faster_than_advised`, added to every account's file (Answers/, ServerAnswers.swift), which
/// the core does not read. `goalDayNotAfterStart` was not printed: it is written by hand from the
/// server's words.
/// ios/SnapAndLogUITests/Fixtures/goal-answers holds those the UI tests use.
extension ServerAnswers {
    /// GET /api/me for Sam, an account with a password and the goal it began with: 2,000, no plan.
    static let goalSam = fromFile("goalSam")
    /// PUT /api/me `{ calorie_goal: 1800 }` by Sam.
    static let goalSamFixed1800 = fromFile("goalSamFixed1800")
    /// GET /api/me for Pat, another account as it began.
    static let goalPat = fromFile("goalPat")
    /// PUT /api/plan by Pat: male, born in 1990, 70 in, light activity, 0.5% a week, a goal weight
    /// of 180 lb, starting 2026-12-19.
    static let goalPatPlan = fromFile("goalPatPlan")
    /// PUT /api/plan by Pat with a birth year of 2015: 400.
    static let goalPlanChild = #"{"error":"The calculated goal is for adults (18 and over). Use a fixed goal instead."}"#
    /// PUT /api/plan by Kim, who logged six weigh-ins from 171.2 lb on 2026-11-25 to 168.5 lb on
    /// 2026-12-18: female, born in 1985, 65.5 in, moderate activity, 0.5% a week, 150 lb, from
    /// 2026-12-01. GET /api/me then answered the same.
    static let goalKimPlan = fromFile("goalKimPlan")
    /// PUT /api/plan by Kim, the same but with a goal day that is not after the plan's start: 400.
    static let goalDayNotAfterStart = #"{"error":"The date to reach your goal weight must be after the plan starts."}"#
    /// PUT /api/plan by Kim, the same but by 2027-06-01: the pace the server worked out.
    static let goalKimByDate = fromFile("goalKimByDate")
    /// PUT /api/me `{ calorie_goal: 1900 }` by Kim then: the plan is still on (`plan_start_day`).
    static let goalKimFixed1900 = fromFile("goalKimFixed1900")
    /// DELETE /api/plan by Kim then: the plan ended, its answers kept.
    static let goalKimPlanEnded = fromFile("goalKimPlanEnded")
    /// PUT /api/plan by Pat, by 2027-06-01 with a goal weight and no weigh-in: 400.
    static let goalNoWeighIn = #"{"error":"Log your weight on the Weight tab first, so the pace can be worked out."}"#

    /// GET /api/days/2026-12-19 for another account as it began, then after PUT /api/me `{ calorie_goal:
    /// 1800 }`: the day's goal follows the account's. Printed the same way, the same day.
    static let goalDayBefore = #"{"day":"2026-12-19","calorie_goal":2000,"protein_goal_g":null,"protein_goal_own":false,"plan":null,"meals":[],"storage_full":false}"#
    static let goalDayAfter = #"{"day":"2026-12-19","calorie_goal":1800,"protein_goal_g":null,"protein_goal_own":false,"plan":null,"meals":[],"storage_full":false}"#
}
