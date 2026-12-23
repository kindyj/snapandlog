/// The answers of a name left empty at an Apple sign-up, and of PUT /api/me/name (#336), printed on
/// 2026-12-09 by `createApp` from server/app.js on the branch apple-name-optional-336 (the daily cap's
/// answer after the review of #354), run in memory on
/// 127.0.0.1 with Apple stubbed by `fakeApple` and the made-up name's digits fixed at 4821, and asked as
/// the app asks (`Snaplog-App-Version: 1.0`, and the bearer token once signed in). Changed only here:
/// the session's token is `ServerAnswers.token`. ios/SnapAndLogUITests/Fixtures/rename-answers holds the
/// same answers for the UI tests.
extension ServerAnswers {
    /// POST /api/apple/signin for an Apple account nobody has, with no name: Apple gave none.
    static let appleNeedsSignUpNoGivenName = #"{"needs_signup":true,"signup_token":"QlC0xH-tfMe2z5nQlMOHEyq1ySBhf1zadKA_YnKOZes","email":"sam@privaterelay.example","name":"","expires_in":900}"#
    /// POST /api/apple/signup for it with the name left empty: made, with a made-up name.
    static let appleSignUpMadeUpName = #"{"user":{"id":1,"name":"Member 4821","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"sam@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-09 15:13:19","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#

    /// PUT /api/me/name by that account, to "Sam Lee": changed.
    static let renamed = #"{"user":{"id":1,"name":"Sam Lee","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"sam@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-09 15:13:19","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// PUT /api/me/name by an account with a password, from "Sam" to "Sammy": changed.
    static let renamedWithPassword = #"{"user":{"id":1,"name":"Sammy","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"email":null,"health_consent":{"at":"2026-12-09 15:13:20","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// PUT /api/me/name's refusals: 409 taken, 400 blank, 400 too long (and 401 `ServerAnswers.wrongPassword`).
    static let renameTaken = #"{"error":"That name is taken."}"#
    static let renameBlank = #"{"error":"That name shows as blank. Use at least one letter, number, symbol or emoji."}"#
    static let renameTooLong = #"{"error":"A name can be at most 30 characters."}"#
    /// PUT /api/me/name by that account after its third try of the UTC day (the daily cap): 429.
    static let renameCapped = #"{"error":"You have tried to change your name 3 times today, which is the most for one day. You can try again after 00:00 UTC."}"#
}
