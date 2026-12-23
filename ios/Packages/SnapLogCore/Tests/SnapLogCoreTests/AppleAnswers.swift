/// Sign in with Apple's answers of the real server (issue #51), printed on 2026-12-08 by `createApp` from
/// server/app.js at de862b7 (PR #332, branch apple-sign-in-server), run in memory on 127.0.0.1 with Apple
/// stubbed by `fakeApple` (server/apple.js), as test/apple.test.js runs it, and asked as the app asks
/// (`Snaplog-App-Version: 1.0`, and the bearer token once signed in). Changed only here: each session's
/// token is `ServerAnswers.token`, and the consent's text is cut short. fakeApple names its accounts'
/// addresses `<who>@privaterelay.example`. ios/SnapAndLogUITests/Fixtures/apple-* hold the same answers
/// for the UI tests, with the consent's words whole.
extension ServerAnswers {
    /// GET /api/config with Sign in with Apple on and the invite code set.
    static let configApple = #"{"google":false,"apple":true,"mail":false,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree that Snap and Log collects and keeps my health data: the meals and foods I log and their photos, (cut short)"}}"#
    /// GET /api/config with Apple off (no APPLE_CLIENT_ID).
    static let configNoApple = #"{"google":false,"apple":false,"mail":false,"signup":"invite","consent":{"version":"2026-12-06","text":"I agree (cut short)"}}"#

    /// POST /api/apple/nonce, and the claim Apple's request carries for it: Node's
    /// `crypto.createHash("sha256").update(nonce).digest("hex")`, as `nonceClaim` in server/apple.js.
    static let appleNonce = #"{"nonce":"1796771736.vhpGPlAthwrt6hYU8tk9WSaiooXJA7-eqquT4WKhMIw.dQhGWiYxKDMyoOErgiZjxFiEGDwAclLvBqJk5-H7yBE","expires_in":600}"#
    static let appleNonceClaim = "668286bd99cd5ef6f0ae8b5f6e24cc3cdc53ffc7b0700d4be5f634b42de81350"
    /// POST /api/me/delete/apple/nonce, and its claim.
    static let deleteNonce = #"{"nonce":"1796771736.oLirQ-kaQ_xUzveQAx3P_KomFdll61LmAN8oC69bz-c.-cTZ86VkucnIuJ8_DGwFBz9QTr7qcGc9aYnu3ql6SNs","expires_in":600}"#
    static let deleteNonceClaim = "9ca9de18f7b63a86dd72b3e40c6d6ec3a03728cfd591a6c3638b610ddfa1c98c"

    /// POST /api/apple/signin for an Apple account nobody has, with the name "Pat".
    static let appleNeedsSignUp = #"{"needs_signup":true,"signup_token":"AvClkjiyuJj19i1BPuqD371Tw65oGB22eaWLvYLjb-o","email":"pat@privaterelay.example","name":"Pat","expires_in":900}"#
    /// The same with no name sent.
    static let appleNeedsSignUpNoName = #"{"needs_signup":true,"signup_token":"yl9d47l1m_-2EVQ8Et5fY-T_hfT4i4ypFmo9IqsCo3Y","email":"sam@privaterelay.example","name":"","expires_in":900}"#
    /// POST /api/apple/signin for the Apple account of "Pat Apple": signed in.
    static let appleSignedIn = #"{"user":{"id":2,"name":"Pat Apple","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"pat@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-08 23:05:36","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/apple/signin with an identity token not taken.
    static let appleFailed = #"{"error":"That Apple sign-in could not be checked. Sign in with Apple again.","apple_failed":true}"#

    /// POST /api/apple/signup: made.
    static let appleSignUpMade = #"{"user":{"id":2,"name":"Pat Apple","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"pat@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-08 23:05:36","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null},"token":"a-made-up-token-for-the-swift-tests-0000000"}"#
    /// POST /api/apple/signup's refusals: 400, 400, 409, 403, 409, 429, 410.
    static let signUpNoAdult = #"{"error":"Tick the box to say you are 18 or older. Snap and Log is for adults only."}"#
    static let signUpNoConsent = #"{"error":"Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."}"#
    static let signUpOldConsent = #"{"error":"The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."}"#
    static let signUpWrongCode = #"{"error":"That invite code is not right."}"#
    static let signUpNameTaken = #"{"error":"That name is taken."}"#
    static let signUpFull = #"{"error":"Sign-ups are full for today. Try again tomorrow."}"#
    static let signUpExpired = #"{"error":"That took too long. Sign in with Apple again."}"#

    /// GET /api/me for an account with Apple and no password.
    static let meAppleOnly = #"{"user":{"id":2,"name":"Pat Apple","role":"user","calorie_goal":2000,"sex":null,"birth_year":null,"height_in":null,"activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,"waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":false,"google":null,"apple":{"email":"pat@privaterelay.example"},"email":null,"health_consent":{"at":"2026-12-08 23:05:36","version":"2026-12-06"},"needs_consent":false,"ai_needs_email":false,"ai":null}}"#

    /// POST /api/me/delete/apple and DELETE /api/me: done, and the refusals.
    static let deleted = #"{"ok":true}"#
    static let deletedByHand = #"{"ok":true,"apple_by_hand":true}"#
    static let deleteWrongAccount = #"{"error":"That is not the Apple account linked to this one. Nothing was deleted.","wrong_account":true}"#
    static let deleteHasPassword = #"{"error":"This account has a password. Confirm with your password instead."}"#
    static let deleteNoPassword = #"{"error":"This account has no password. Confirm with Apple instead."}"#
}
