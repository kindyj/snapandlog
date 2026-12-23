/// Sign in with Google's answers of the real server, for the iPhone app's routes (#351), printed on
/// 2026-12-19 by `createApp` from server/app.js at ac67f9c with this branch's change to DELETE
/// /api/me/google, run in memory on 127.0.0.1 with Google stubbed by `fakeGoogleApp` (server/google.js)
/// and Apple by `fakeApple`, as test/google-app.test.js runs it, and asked as the app asks
/// (`Snaplog-App-Version: 1.0`, and the bearer token once signed in). Changed only here: each session's
/// token is `ServerAnswers.token`, and the consent's text is cut short. fakeGoogleApp names its accounts'
/// addresses `<who>@example.com`. ios/SnapAndLogUITests/Fixtures/google-answers holds the same answers
/// for the UI tests, with the consent's words whole.
extension ServerAnswers {
    /// GET /api/config with Sign in with Google on for the app, Apple on, and the invite code set.
    static let configGoogle = #"{"google":true,"google_app":true,"apple":true,"mail":false,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#
    /// GET /api/config with Google off for the app (no GOOGLE_IOS_CLIENT_ID).
    static let configNoGoogleApp = #"{"google":true,"google_app":false,"apple":true,"mail":false,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#

    /// POST /api/google/nonce, and the claim the app asks Google to put in the ID token for it: Node's
    /// `crypto.createHash("sha256").update(nonce).digest("hex")`, as `nonceHash` in server/google.js.
    static let googleNonce = #"{"nonce":"1797708399.Ad7EaYVAhyZXccqWskmWutbxk48KbETOW6-ptRfJNfo.F4mlSOYZPCgMWCoymoAsjbcipGRsSDTwrlvTLKSMIqI","expires_in":600}"#
    static let googleNonceClaim = "a052e4be3b8eac6a4de0081e21ddd64f4b899230818a3013f85624cc9d90aa83"

    /// POST /api/google/signin for the Google account "pat", which nobody has.
    static let googleNeedsSignUp = #"{"needs_signup":true,"signup_token":"fWclnYnky4JGqH6jzIWGAddZmuOEAq6nzv7kBOOk0Ck","email":"pat@example.com","name":"Pat","expires_in":900}"#
    /// POST /api/google/signin for the account "Pat Google" made with it: signed in.
    static let googleSignedIn = #"{"user":{"id":1,"name":"Pat Google","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":{"email":"pat@example.com"},"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 19:16:39","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// 401 to POST /api/google/signin, POST /api/me/google and POST /api/me/delete/google with an ID token not taken.
    static let googleFailed = #"{"error":"That Google sign-in could not be checked. Sign in with Google again.","google_failed":true}"#

    /// POST /api/google/signup: made.
    static let googleSignUpMade = #"{"user":{"id":1,"name":"Pat Google","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":{"email":"pat@example.com"},"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 19:16:39","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/google/signup's refusals: 400 for a name of nothing, 410 for a sign-up run out.
    static let googleSignUpBlankName = #"{"error":"That name shows as blank. Use at least one letter, number, symbol or emoji."}"#
    static let googleSignUpExpired = #"{"error":"That took too long. Sign in with Google again."}"#

    /// GET /api/me for the account made with Google, which has no password: Google cannot be unlinked.
    static let meGoogleOnly = #"{"user":{"id":1,"name":"Pat Google","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":{"email":"pat@example.com"},"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 19:16:39","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// GET /api/me for an account with a password and nothing linked.
    static let mePasswordNothingLinked = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 10:00:00","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#

    /// POST /api/me/google/nonce.
    static let linkNonce = #"{"nonce":"1797708399.3rJO5-xdLoosk0YtwIMnaBu8BUjXLotk11mj97eef0w.1vNr6m46iZXcZXRqc0OT0aFo8kusq4o762QkxxjWk6Q","expires_in":600}"#
    /// POST /api/me/google: linked to the password account "Sam"; it can be unlinked.
    static let linkedPassword = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":{"email":"sam@example.com"},"apple":null,"can_unlink_google":true,"email":null,"health_consent":{"at":"2026-12-19 10:00:00","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// POST /api/me/google: linked to the account "Ann", which has Apple and no password, Apple on.
    static let linkedApple = #"{"user":{"id":3,"name":"Ann","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":{"email":"ann@example.com"},"apple":{"email":"ann@privaterelay.example"},"can_unlink_google":true,"email":null,"health_consent":{"at":"2026-12-19 10:00:00","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// POST /api/me/google's two refusals.
    static let linkTaken = #"{"error":"That Google account already opens a different account here, so it was not linked."}"#
    static let linkAlready = #"{"error":"A Google account is already linked. Unlink it first to link another."}"#
    /// DELETE /api/me/google: unlinked from "Sam".
    static let unlinkedPassword = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 10:00:00","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// 409 to DELETE /api/me/google from the account made with Google.
    static let unlinkOnlyWay = #"{"error":"Google is the only way into this account, so it cannot be unlinked."}"#
    /// 404 to POST /api/me/google/nonce and POST /api/me/delete/google/nonce with Google off for the app.
    static let notFound = #"{"error":"Not found."}"#

    /// POST /api/me/delete/google/nonce.
    static let googleDeleteNonce = #"{"nonce":"1797708399.WdBB6NPx2GNPwzwkSNtVRnHFTNP9xdteWTeE8g1-8oA.yFaFerjbiz4HIstbVOpeIFCd3I_StfniBZvp3UcpO8A","expires_in":600}"#
    /// 403 to POST /api/me/delete/google with another Google account.
    static let googleDeleteWrongAccount = #"{"error":"That is not the Google account linked to this one. Nothing was deleted.","wrong_account":true}"#
    /// 409 to DELETE /api/me from the account made with Google.
    static let deleteConfirmWithGoogle = #"{"error":"This account has no password. Confirm with Google instead."}"#
}
