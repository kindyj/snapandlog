/// The answers of the real server to making an account with a password and to "Forgot password?" (#31, A1),
/// printed on 2026-12-19 by `createApp` from server/app.js at b633982, run in memory on 127.0.0.1 with
/// email on (a stand-in sender, `publicUrl` set) and Sign in with Apple on (`fakeApple`), as
/// test/app-token.test.js runs it, and asked as the app asks (`Snaplog-App-Version: 1.0`, no token).
/// Changed here, beside the fields changed since in the files of Answers/ (ServerAnswers.swift): the token
/// is `ServerAnswers.token`, and the consent's text is cut short.
/// ios/SnapAndLogUITests/Fixtures/sign-up-answers holds answers printed the same way for the UI tests, with
/// the consent's words whole.
extension ServerAnswers {
    /// GET /api/config with the invite code set, email on and Apple on.
    static let configMail = fromFile("configMail")
    /// GET /api/config with OPEN_SIGNUP=1 and email on.
    static let configOpenMail = fromFile("configOpenMail")

    /// POST /api/register with no address: made.
    static let registerMade = fromFile("registerMade")
    /// POST /api/register with an address: made, and its link asked for.
    static let registerMadeWithEmail = fromFile("registerMadeWithEmail")
    /// POST /api/register with an address while the visitor's asks for email were full
    /// (`mailVisitorPerHour` set to 0): made, the address kept, no link asked for.
    static let registerMadeLinkNotSent = fromFile("registerMadeLinkNotSent")
    /// POST /api/register with open sign-up and an address: the AI needs the address confirmed.
    static let registerOpenWithEmail = fromFile("registerOpenWithEmail")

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
