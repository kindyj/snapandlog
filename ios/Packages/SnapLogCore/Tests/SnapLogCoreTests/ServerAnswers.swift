import Foundation

/// Answers of the real server, for the tests. Printed on 2026-12-08 by `createApp` from server/app.js
/// at commit 01d36e5, run in memory on 127.0.0.1 with the AI stubbed, as test/app-token.test.js runs it,
/// and asked as the app asks: `Snaplog-App-Version: 1.0`, and the bearer token once signed in. Changed
/// here, beside the fields changed since (below): the token is made up, and the consent's text is cut short
/// (its words are pinned in test/open-signup.test.js). A new route's answers are printed the same way, not
/// written by hand.
///
/// The account answers (`user`) and GET /api/config's, here and in the other `...Answers.swift` files, are
/// each a file of Answers/, one JSON text with the answer's body. test/canned-answers.test.js holds every
/// file there to the field names and JSON types the server sends, and fails on one it does not name. So a
/// file has the fields the server sends now, not only those it sent when the answer was printed
/// (kindyj/snapandlog#89). `configFromAnOlderServer` and `meEveryFieldWithASeat` are made from two of
/// them, by taking fields out.
enum ServerAnswers {
    static let token = "a-made-up-token-for-the-swift-tests-0000000"

    /// The text of `Answers/<name>.json`, without the line break that ends the file.
    static func fromFile(_ name: String) -> String {
        guard let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Answers"),
              let text = try? String(contentsOf: url, encoding: .utf8) else {
            fatalError("Answers/\(name).json is not in the tests' resources, or is not UTF-8 text")
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// GET /api/config, with the invite code set and email on.
    static let config = fromFile("config")
    /// GET /api/config with OPEN_SIGNUP=1 and no email.
    static let configOpen = fromFile("configOpen")
    /// GET /api/config with no invite code set.
    static let configClosed = fromFile("configClosed")
    /// `config` from a server from before Sign in with Apple and the app's Sign in with Google.
    static let configFromAnOlderServer = config.replacingOccurrences(of: #""google_app":false,"apple":false,"#, with: "")

    /// POST /api/register with an email address.
    static let registerWithEmail = fromFile("registerWithEmail")
    /// POST /api/login.
    static let login = fromFile("login")
    /// GET /api/me.
    static let me = fromFile("me")
    /// GET /api/me for an account with every field but `apple` filled in, a linked Google account, a confirmed
    /// address, and a seat in the free AI program that has started (the rows were set in the database).
    static let meEveryField = fromFile("meEveryField")
    /// The same without `can_unlink_google`, which an older server does not send: for GoogleSignInTests.
    static let meEveryFieldWithASeat = meEveryField.replacingOccurrences(of: #""can_unlink_google":true,"#, with: "")
    /// POST /api/register with open sign-up: the AI needs a confirmed address, and the program has started.
    static let registerOpen = fromFile("registerOpen")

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
