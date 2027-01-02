/// The answers of a name left empty at an Apple sign-up, and of PUT /api/me/name (#336), printed on
/// 2026-12-09 by `createApp` from server/app.js on the branch apple-name-optional-336 (the daily cap's
/// answer after the review of #354), run in memory on 127.0.0.1 with Apple stubbed by `fakeApple` and the
/// made-up name's digits fixed at 4821, and asked as the app asks (`Snaplog-App-Version: 1.0`, and the
/// bearer token once signed in). Changed here, beside the fields changed since in the files of Answers/
/// (ServerAnswers.swift): the session's token is `ServerAnswers.token`.
/// ios/SnapAndLogUITests/Fixtures/rename-answers holds the same answers for the UI tests.
extension ServerAnswers {
    /// POST /api/apple/signin for an Apple account nobody has, with no name: Apple gave none.
    static let appleNeedsSignUpNoGivenName = #"{"needs_signup":true,"signup_token":"QlC0xH-tfMe2z5nQlMOHEyq1ySBhf1zadKA_YnKOZes","email":"sam@privaterelay.example","name":"","expires_in":900}"#
    /// POST /api/apple/signup for it with the name left empty: made, with a made-up name.
    static let appleSignUpMadeUpName = fromFile("appleSignUpMadeUpName")

    /// PUT /api/me/name by that account, to "Sam Lee": changed.
    static let renamed = fromFile("renamed")
    /// PUT /api/me/name by an account with a password, from "Sam" to "Sammy": changed.
    static let renamedWithPassword = fromFile("renamedWithPassword")
    /// PUT /api/me/name's refusals: 409 taken, 400 blank, 400 too long (and 401 `ServerAnswers.wrongPassword`).
    static let renameTaken = #"{"error":"That name is taken."}"#
    static let renameBlank = #"{"error":"That name shows as blank. Use at least one letter, number, symbol or emoji."}"#
    static let renameTooLong = #"{"error":"A name can be at most 30 characters."}"#
    /// PUT /api/me/name by that account after its third try of the UTC day (the daily cap): 429.
    static let renameCapped = #"{"error":"You have tried to change your name 3 times today, which is the most for one day. You can try again after 00:00 UTC."}"#
}
