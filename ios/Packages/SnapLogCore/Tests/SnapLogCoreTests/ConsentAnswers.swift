/// "Before you go on"'s answers of the real server (issue #335), printed on 2026-12-09 by `createApp` from
/// server/app.js at 48e2c02, run in memory on 127.0.0.1 with Apple stubbed by `fakeApple`, as
/// test/apple.test.js runs it, and asked as the app asks (`Snaplog-App-Version: 1.0` and the bearer
/// token). The account signs in only with Apple, and its newest consent is to an earlier wording,
/// "2026-01-01", a row put in the database, as every account's is once `HEALTH_CONSENT`'s version is
/// raised. GET /api/config, asked with the token, answered as `ServerAnswers.configApple`, whose consent's
/// text is cut short there. ios/SnapAndLogUITests/Fixtures/consent-answers holds the same answers for the
/// UI tests.
extension ServerAnswers {
    /// GET /api/me: the account is asked for the consent in force.
    static let meNeedsConsent = #"{"user":{"id":2,"name":"Pat Apple","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"pat@privaterelay.example"},"email":null,"health_consent":{"at":"2026-01-01 09:00:00","version":"2026-01-01"},"needs_consent":true,"ai_needs_email":false,"ai":null}}"#
    /// POST /api/me/consent with both boxes and the version in force: agreed.
    static let consentAgreed = #"{"user":{"id":2,"name":"Pat Apple","role":"user","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"pat@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-09 10:00:00","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#
    /// POST /api/me/consent's refusals: neither box (400), the consent's box alone unticked (400), and the
    /// earlier wording's version (409).
    static let consentNoAdult = #"{"error":"Tick the box to say you are 18 or older. Snap and Log is for adults only."}"#
    static let consentNoConsent = #"{"error":"Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."}"#
    static let consentOldWording = #"{"error":"The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."}"#
}
