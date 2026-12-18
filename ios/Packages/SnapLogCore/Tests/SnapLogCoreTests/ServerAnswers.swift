/// Answers of the real server, for the tests. Printed on 2026-12-08 by `createApp` from server/app.js
/// at commit 01d36e5, run in memory on 127.0.0.1 with the AI stubbed, as test/app-token.test.js runs it,
/// and asked as the app asks: `Snaplog-App-Version: 1.0`, and the bearer token once signed in. Changed
/// only here: the token is made up, and the consent's text is cut short (its words are pinned in
/// test/open-signup.test.js). A new route's answers are printed the same way, not written by hand.
enum ServerAnswers {
    static let token = "a-made-up-token-for-the-swift-tests-0000000"

    /// GET /api/config, with the invite code set and email on.
    static let config = #"{"google":false,"mail":true,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree that Snap and Log collects and keeps my health data: the meals and foods I log and their photos, (cut short)"}}"#
    /// GET /api/config with OPEN_SIGNUP=1 and no email.
    static let configOpen = #"{"google":false,"mail":false,"signup":"open","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#
    /// GET /api/config with no invite code set.
    static let configClosed = #"{"google":false,"mail":false,"signup":"closed","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#

    /// POST /api/register with an email address.
    static let registerWithEmail = #"{"user":{"id":1,"name":"Pat","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":{"address":"pat@example.com","confirmed":false},"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"email_sent":true,"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/login.
    static let login = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":null,"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// GET /api/me.
    static let me = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":null,"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// GET /api/me for an account with every field filled in, a linked Google account, a confirmed
    /// address, and a seat in the free AI program that has started (the rows were set in the database).
    static let meEveryFieldWithASeat = #"{"user":{"id":1,"name":"Pat","role":"user","calorie_goal":2000,"sex":"female","birth_date":"1990-05-01","height_in":65.5,"activity":1.375,"pace_pct":0.5,"goal_weight_lb":140,"protein_goal_g":120,"goal_day":"2027-06-01","plan_start_day":"2026-12-01","waist_in":32,"waist_weight_lb":160.2,"shirt_size":"M","shirt_weight_lb":158,"has_password":true,"google":{"email":"pat@gmail.example"},"email":{"address":"pat@example.com","confirmed":true},"health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":{"per":"day","allowed":10,"used":0,"left":10,"renews_at":"2026-12-09T00:00:00.000Z","shared_out":false,"paused":false,"heading":"AI uses today","left_text":"10 of 10 AI uses left today.","out_text":"You have used all 10 of today's AI uses. More come on {date}.","note":{"text":"You hold an early-adopter seat, with 10 AI uses a day, free. Save a meal or a weight by {date} to keep it.","at":"2027-01-07T13:47:38.000Z"},"notice":{"text":"Thank you for helping us test Snap and Log. You hold an early-adopter seat. It gives you 10 AI uses a day, free. You keep it for as long as you save a meal or a weight at least once every 30 days. After 30 days with neither, the seat ends and you have 3 free AI uses a month. You keep everything you have logged. Settings shows the date."}}}}"#
    /// POST /api/register with open sign-up: the AI needs a confirmed address, and the program has started.
    static let registerOpen = #"{"user":{"id":1,"name":"Kim","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"email":null,"health_consent":{"at":"2026-12-08 13:47:38","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":true,"ai":{"per":"month","allowed":3,"used":0,"left":3,"renews_at":"2027-01-01T00:00:00.000Z","shared_out":false,"paused":false,"heading":"Free AI uses this month","left_text":"3 of 3 free AI uses left this month.","out_text":"You have used all 3 of this month's free AI uses. They come back on {date}.","note":null,"notice":null}},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#

    /// 403 to any request from app 1.0 when the server's minimum is 2.1.
    static let appTooOld = #"{"error":"This version of the app is too old. Update Snap and Log to keep using it.","app_too_old":true,"min_app_version":"2.1"}"#
    /// 400 to a request with a bearer token and no Snaplog-App-Version.
    static let noVersion = #"{"error":"A request from the app must say the app's version in Snaplog-App-Version, as one to three whole numbers such as 1.4.2."}"#
    /// 401 to a token that names no live session.
    static let pleaseSignIn = #"{"error":"Please sign in."}"#
    /// 401 to POST /api/login with a wrong password.
    static let wrongNameOrPassword = #"{"error":"Wrong name or password."}"#
    /// 401 to DELETE /api/me with a wrong password.
    static let wrongPassword = #"{"error":"Wrong password.","wrong_password":true}"#
    /// 403 to POST /api/analyze from an open sign-up account with no confirmed address, on a server
    /// that can neither send email nor sign in with Google.
    static let needsEmail = #"{"error":"The AI needs a confirmed email address or a linked Google account, and this server cannot confirm either yet. You can still log by barcode, by typing the numbers, or by logging a past meal again.","needs_email":true}"#
    /// 409 to POST /api/register with a name that has an account.
    static let nameTaken = #"{"error":"That name is taken."}"#
    /// 413 to POST /api/meals with a body over 400 kb.
    static let tooLarge = #"{"error":"That request is too large."}"#
    /// 429 to the seventh wrong POST /api/login for one name, with `Retry-After: 1`.
    static let nameWait = #"{"error":"Too many wrong tries for that name. Wait 1 second and try again."}"#
}
