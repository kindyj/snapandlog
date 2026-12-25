/// Today's answers for the line about a calculated goal (`PlanLine`) and the message to a seat holder,
/// printed on 2026-12-22 by `createApp` from server/app.js at commit 52700b2, run in memory on 127.0.0.1
/// with the AI stubbed, as ServerAnswers.swift says. Pat has a plan from 2026-12-01 at 0.5% a week (0 for
/// `planHold`, and worked out from a goal day for `planByDate`), and weigh-ins changed between the answers.
/// Ari's seat was written into the database. None is changed, but for the fields changed since in the files
/// of Answers/. ios/SnapAndLogUITests/Fixtures/today-plan-answers and today-answers hold the same for the
/// UI tests.
extension ServerAnswers {
    /// GET /api/days/2026-12-22 with the plan on and no weigh-in: no plan for the day, and the fixed goal.
    static let planNeedsWeight = #"{"day":"2026-12-22","calorie_goal":2000,"protein_goal_g":150,"protein_goal_own":false,"plan":null,"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22, the last weigh-in ten days before: no adjustment.
    static let planOnPace = #"{"day":"2026-12-22","calorie_goal":1800,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":1800,"floored":false,"tdee":2291,"deficit":446,"adjustment":0,"weight_lb":178.2,"goal_weight_lb":177.7,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22, weighed in over the goal-weight line.
    static let planOver = #"{"day":"2026-12-22","calorie_goal":1600,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":1600,"floored":false,"tdee":2296,"deficit":447,"adjustment":-224,"weight_lb":178.9,"goal_weight_lb":177.7,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22, weighed in under it.
    static let planUnder = #"{"day":"2026-12-22","calorie_goal":2100,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":2100,"floored":false,"tdee":2281,"deficit":442,"adjustment":221,"weight_lb":176.8,"goal_weight_lb":177.7,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22, weighed in under the goal weight itself.
    static let planReached = #"{"day":"2026-12-22","calorie_goal":2100,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":2100,"floored":false,"tdee":2090,"deficit":0,"adjustment":0,"weight_lb":149.6,"goal_weight_lb":177.7,"reached_goal":true},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22 with a pace of 0.
    static let planHold = #"{"day":"2026-12-22","calorie_goal":2300,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":2300,"floored":false,"tdee":2283,"deficit":0,"adjustment":0,"weight_lb":177,"goal_weight_lb":180.4,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22 for a small person: the goal held at the minimum, no adjustment.
    static let planFloored = #"{"day":"2026-12-22","calorie_goal":1200,"protein_goal_g":null,"protein_goal_own":false,"plan":{"calorie_goal":1200,"floored":true,"tdee":1398,"deficit":321,"adjustment":0,"weight_lb":128.4,"goal_weight_lb":128.6,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// The same, weighed in over the line.
    static let planFlooredOver = #"{"day":"2026-12-22","calorie_goal":1200,"protein_goal_g":null,"protein_goal_own":false,"plan":{"calorie_goal":1200,"floored":true,"tdee":1412,"deficit":328,"adjustment":-164,"weight_lb":131,"goal_weight_lb":128.6,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/days/2026-12-22 with a goal day, whose pace is 0.7094145618846692.
    static let planByDate = #"{"day":"2026-12-22","calorie_goal":1600,"protein_goal_g":150,"protein_goal_own":false,"plan":{"calorie_goal":1600,"floored":false,"tdee":2281,"deficit":627,"adjustment":-50,"weight_lb":176.8,"goal_weight_lb":176.6,"reached_goal":false},"meals":[],"storage_full":false}"#
    /// GET /api/me for Ari, given a seat: the message, not closed yet.
    static let noticeShown = fromFile("noticeShown")
    /// POST /api/me/ai-notice then; GET /api/me answers the same.
    static let noticeClosed = fromFile("noticeClosed")
}
