/// The answers of the Settings cards of C7 and A10 of #31: PUT /api/protein-goal, GET /api/usage, POST
/// /api/feedback and POST /api/logout/all, with the accounts and the day they go with, printed on
/// 2026-12-19 by `createApp` from server/app.js at commit 56de4ea, run in memory on 127.0.0.1 with the AI
/// stubbed (fakeAnalyzer, $0.018 a call), as test/app-token.test.js runs it, and asked as the app asks
/// (`Snaplog-App-Version: 1.0`, and the bearer token). Sam signed up with the invite code; one call with a
/// model the server has no price for was written into `ai_calls` beside the three. Ari signed up before the
/// free AI program started and held a seat once it did (`openSignup`); Lee signed up after, with the
/// month's free uses. Nothing changed but the fields changed since in the files of Answers/
/// (ServerAnswers.swift). ios/SnapAndLogUITests/Fixtures/settings-answers holds those the UI tests use.
extension ServerAnswers {
    /// GET /api/usage by Sam before any AI call.
    static let settingsUsageNone = #"{"month":"2026-12","estimates":0,"cost_usd":0,"unpriced":0,"recent":[]}"#
    /// GET /api/usage by Ari after three AI calls.
    static let settingsUsageThree = #"{"month":"2026-12","estimates":3,"cost_usd":0.05399999999999999,"unpriced":0,"recent":[{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018},{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018},{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018}]}"#
    /// GET /api/usage by Sam after three AI calls and the one with no price.
    static let settingsUsageUnpriced = #"{"month":"2026-12","estimates":4,"cost_usd":0.05399999999999999,"unpriced":1,"recent":[{"utc_day":"2026-12-19","model":"claude-unknown-9","input_tokens":1000,"output_tokens":100,"cost_usd":null},{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018},{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018},{"utc_day":"2026-12-19","model":"claude-opus-5-5","input_tokens":2000,"output_tokens":500,"cost_usd":0.018}]}"#
    /// GET /api/me for Sam: no protein goal, no goal weight, no free AI program.
    static let settingsSam = fromFile("settingsSam")
    /// PUT /api/protein-goal `{ protein_goal_g: 120 }` by Sam.
    static let settingsProtein120 = fromFile("settingsProtein120")
    /// PUT /api/protein-goal `{ protein_goal_g: null }` by Sam then.
    static let settingsProteinNone = fromFile("settingsProteinNone")
    /// PUT /api/protein-goal `{ protein_goal_g: 5 }`: 400, in zod's words.
    static let settingsProteinTooSmall = #"{"error":"protein_goal_g: Too small: expected number to be >=10"}"#
    /// GET /api/days/2026-12-19 for Sam with a goal of 120 g.
    static let settingsDayProtein120 = #"{"day":"2026-12-19","calorie_goal":2000,"protein_goal_g":120,"protein_goal_own":true,"plan":null,"meals":[],"storage_full":false}"#
    /// GET /api/me for Ari, who holds a seat, after three AI calls: 7 of 10 left, and the seat's note.
    static let settingsAriSeat = fromFile("settingsAriSeat")
    /// GET /api/me for Ari after ten: none left until the next UTC day.
    static let settingsAriOut = fromFile("settingsAriOut")
    /// GET /api/me for Lee, signed up after the program started: 3 a month, no note.
    static let settingsLeeMonth = fromFile("settingsLeeMonth")
    /// POST /api/feedback with only white space: 400.
    static let feedbackBlank = #"{"error":"Write a message first."}"#
    /// POST /api/feedback with 2,001 characters: 400.
    static let feedbackTooLong = #"{"error":"A message can be at most 2,000 characters. Yours is 2,001."}"#
    /// POST /api/feedback taken: 201.
    static let feedbackSent = #"{"ok":true}"#
    /// POST /api/feedback, the sixth in 24 hours: 429.
    static let feedbackTooMany = #"{"error":"You have sent 5 messages in the last 24 hours, the most an account can. Please try again tomorrow."}"#
    /// POST /api/logout/all by Sam, signed in twice: both sessions ended.
    static let loggedOutEverywhere = #"{"ok":true,"ended":2}"#
}
