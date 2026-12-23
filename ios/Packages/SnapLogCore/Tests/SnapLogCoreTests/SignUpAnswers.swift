/// The answers of the real server to making an account with a password and to "Forgot password?" (#31,
/// A1), printed on 2026-12-19 by `createApp` from server/app.js at b633982, run in memory on 127.0.0.1
/// with email on (a stand-in sender, `publicUrl` set) and Sign in with Apple on (`fakeApple`), as
/// test/app-token.test.js runs it, and asked as the app asks (`Snaplog-App-Version: 1.0`, no token).
/// Changed only here: the token is `ServerAnswers.token`, and the consent's text is cut short.
/// ios/SnapAndLogUITests/Fixtures/sign-up-answers holds answers printed the same way for the UI tests,
/// with the consent's words whole.
extension ServerAnswers {
    /// GET /api/config with the invite code set, email on and Apple on.
    static let configMail = #"{"google":false,"google_app":false,"apple":true,"mail":true,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree that Snap and Log collects and keeps my health data: the meals and foods I log and their photos, (cut short)"}}"#
    /// GET /api/config with OPEN_SIGNUP=1 and email on.
    static let configOpenMail = #"{"google":false,"google_app":false,"apple":true,"mail":true,"signup":"open","consent":{"version":"2026-12-06","text":"I agree that Snap and Log collects and keeps my health data: the meals and foods I log and their photos, (cut short)"}}"#

    /// POST /api/register with no address: made.
    static let registerMade = #"{"user":{"id":1,"name":"Pat","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":null,"health_consent":{"at":"2026-12-19 17:01:14","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/register with an address: made, and its link asked for.
    static let registerMadeWithEmail = #"{"user":{"id":2,"name":"Sam","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":{"address":"sam@example.com","confirmed":false},"health_consent":{"at":"2026-12-19 17:01:14","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"email_sent":true,"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/register with an address while the visitor's asks for email were full
    /// (`mailVisitorPerHour` set to 0): made, the address kept, no link asked for.
    static let registerMadeLinkNotSent = #"{"user":{"id":1,"name":"Pat","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":{"address":"pat@example.com","confirmed":false},"health_consent":{"at":"2026-12-19 17:01:15","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"email_sent":false,"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/register with open sign-up and an address: the AI needs the address confirmed.
    static let registerOpenWithEmail = #"{"user":{"id":1,"name":"Kim","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":true,"google":null,"apple":null,"can_unlink_google":false,"email":{"address":"kim@example.com","confirmed":false},"health_consent":{"at":"2026-12-19 17:01:15","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":true,"ai":{"per":"month","allowed":3,"used":0,"left":3,"renews_at":"2027-01-01T00:00:00.000Z","shared_out":false,"paused":false,"heading":"Free AI uses this month","left_text":"3 of 3 free AI uses left this month.","out_text":"You have used all 3 of this month's free AI uses. They come back on {date}.","note":null,"notice":null}},"email_sent":true,"token":"a-made-up-token-for-the-swift-tests-0000000"}"#

    /// POST /api/register's refusals: 400, 400, 403, 409, 409, 400, 400, 400, 400, 429.
    static let registerNoAdult = #"{"error":"Tick the box to say you are 18 or older. Snap and Log is for adults only."}"#
    static let registerNoConsent = #"{"error":"Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."}"#
    static let registerWrongCode = #"{"error":"That invite code is not right."}"#
    static let registerOldConsent = #"{"error":"The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."}"#
    static let registerNameTaken = #"{"error":"That name is taken."}"#
    /// A password of 5 characters, which the app never sends (`PasswordSignUpForm.hold`).
    static let registerShortPassword = #"{"error":"password: Too small: expected string to have >=8 characters"}"#
    static let registerBlankName = #"{"error":"That name shows as blank. Use at least one letter, number, symbol or emoji."}"#
    static let registerBadEmail = #"{"error":"That is not an email address. Fix it, or leave it out."}"#
    /// An address whose domain takes no mail (the stand-in DNS said so of nomail.example).
    static let registerNoMailDomain = #"{"error":"Email cannot be delivered to nomail.example, so the link would never arrive. Check the address for a typo, or leave it out for now; you can add it in Settings later."}"#
    static let registerFull = #"{"error":"Sign-ups are full for today. Try again tomorrow."}"#

    /// POST /api/password/forgot: taken, whether or not the address is on an account.
    static let forgotTaken = #"{"ok":true}"#
    /// Its refusals: 400, 429 (the visitor's asks for email this hour), and 503 on a server with no email.
    static let forgotNotAnAddress = #"{"error":"That is not an email address."}"#
    static let forgotTooMany = #"{"error":"A lot of emails have been asked for from your network in the last hour. Try again in an hour."}"#
    static let forgotMailOff = #"{"error":"Email is not set up on this server yet, so no email can be sent."}"#
}
