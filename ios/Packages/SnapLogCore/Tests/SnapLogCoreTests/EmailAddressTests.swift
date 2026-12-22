import Foundation
import SnapLogCore
import Testing

// Settings' email address card (C8 of #31): what holds the form back, the bodies, the page's words for
// each state of an account, and what is done with each refusal, in the server's own words.

/// An account as GET /api/me gives it, with the fields the card reads.
private func account(
    email: String = "null", hasPassword: Bool = true, role: String = "user", aiNeedsEmail: Bool = false
) throws -> User {
    let text = """
    {"user":{"id":1,"name":"Sam","role":"\(role)","calorie_goal":2000,"sex":null,"birth_date":null,"height_in":null,\
    "activity":null,"pace_pct":null,"goal_weight_lb":null,"protein_goal_g":null,"goal_day":null,"plan_start_day":null,\
    "waist_in":null,"waist_weight_lb":null,"shirt_size":null,"shirt_weight_lb":null,"has_password":\(hasPassword),\
    "google":null,"apple":null,"can_unlink_google":false,"email":\(email),\
    "health_consent":{"at":"2026-12-22 15:36:56","version":"2026-12-06"},"needs_consent":false,\
    "ai_needs_email":\(aiNeedsEmail),"ai":null}}
    """
    return try JSONDecoder().decode(UserAnswer.self, from: Data(text.utf8)).user
}

private let unconfirmed = #"{"address":"sam@example.com","confirmed":false}"#
private let confirmed = #"{"address":"sam@example.com","confirmed":true}"#

private func config(mail: Bool, google: Bool) throws -> Config {
    let text = #"{"google":\#(google),"mail":\#(mail),"signup":"invite","consent":{"version":"2026-12-06","text":"I agree"}}"#
    return try JSONDecoder().decode(Config.self, from: Data(text.utf8))
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

@Test func theFormIsHeldAsSafariHoldsThePages() {
    var form = EmailAddressForm()
    #expect(form.hold() == .empty(.email))
    form.email = "   "
    #expect(form.hold() == .empty(.email), "spaces alone are an empty address")
    form.email = "sam"
    #expect(form.hold() == .notAnAddress, "said before the empty password")
    form.email = " sam@example.com "
    #expect(form.hold() == .empty(.password))
    form.password = "longenough"
    #expect(form.hold() == nil)
}

@Test func theBodiesAreAsThePageSendsThem() throws {
    var form = EmailAddressForm()
    form.email = " Sam@Example.com "
    form.password = " long enough "
    #expect(try json(form.changeBody) == #"{"email":"Sam@Example.com","password":" long enough "}"#)
    #expect(try json(form.removeBody) == #"{"password":" long enough "}"#)
    // Remove is not held by the fields: an empty password is sent, for the server to refuse.
    #expect(try json(EmailAddressForm().removeBody) == #"{"password":""}"#)
}

@Test func theCardIsForAPasswordAccountAndHiddenWithNoAddressWhereNoneCanBeSent() throws {
    #expect(!EmailAddressCard.shown(try account(hasPassword: false), mail: true))
    #expect(EmailAddressCard.shown(try account(), mail: true))
    #expect(EmailAddressCard.shown(try account(), mail: nil), "as on a server that sends email until it is known")
    #expect(!EmailAddressCard.shown(try account(), mail: false))
    #expect(EmailAddressCard.shown(try account(email: confirmed), mail: false))
}

@Test func theConfigIsAskedForOnlyWhereTheCardNeedsIt() throws {
    #expect(!EmailAddressCard.needsConfig(try account()))
    #expect(EmailAddressCard.needsConfig(try account(email: confirmed)))
    #expect(EmailAddressCard.needsConfig(try account(aiNeedsEmail: true)))
    #expect(!EmailAddressCard.needsConfig(try account(hasPassword: false, aiNeedsEmail: true)))
}

@Test func theStateOfTheAddressIsSaidInThePagesWords() throws {
    let none = try account()
    #expect(EmailAddressCard.status(none) == "None.")
    #expect(EmailAddressCard.fieldLabel(none) == "Email address")
    #expect(!EmailAddressCard.waitsForConfirmation(none))
    #expect(!EmailAddressCard.offersResend(none, mail: true))

    let waiting = try account(email: unconfirmed)
    #expect(EmailAddressCard.status(waiting) == "sam@example.com: not confirmed yet. Open the link we emailed to it; the link works for 24 hours.")
    #expect(EmailAddressCard.fieldLabel(waiting) == "A new email address")
    #expect(EmailAddressCard.waitsForConfirmation(waiting))
    #expect(EmailAddressCard.offersResend(waiting, mail: nil))
    #expect(EmailAddressCard.offersResend(waiting, mail: true))
    #expect(!EmailAddressCard.offersResend(waiting, mail: false))

    let done = try account(email: confirmed)
    #expect(EmailAddressCard.status(done) == #"sam@example.com: confirmed. If you forget your password, "Forgot password?" on the sign-in screen emails it a link."#)
    #expect(!EmailAddressCard.offersResend(done, mail: true))
    #expect(EmailAddressCard.status(try account(email: confirmed, role: "admin")) ==
        "sam@example.com: confirmed. Email reset is off for this account: if you forget your password, the host resets it.")
}

@Test func anAccountWithNoConfirmedAddressIsWarned() throws {
    let plain = "Without a confirmed email address, a forgotten password cannot be reset."
    #expect(EmailAddressCard.warning(try account(), config: nil) == plain)
    #expect(EmailAddressCard.warning(try account(email: unconfirmed), config: nil) == plain)
    #expect(EmailAddressCard.warning(try account(email: confirmed), config: nil) == nil)
    #expect(EmailAddressCard.warning(try account(role: "admin"), config: nil) ==
        "Without a confirmed email address, the host cannot bring back a forgotten password for this account.")
    let locked = try account(aiNeedsEmail: true)
    #expect(EmailAddressCard.warning(locked, config: nil) == nil, "the words wait for the server's settings")
    #expect(EmailAddressCard.warning(locked, config: try config(mail: true, google: true)) ==
        "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used unless a Google account is linked.")
    #expect(EmailAddressCard.warning(locked, config: try config(mail: true, google: false)) ==
        "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used.")
}

@Test func eachRefusalIsTheServersSentence() {
    func refusal(_ status: Int, _ body: String) -> EmailAddressRefusal {
        EmailAddressRefusal.from(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil)!)
    }
    #expect(refusal(400, #"{"error":"That is not an email address."}"#) == .show("That is not an email address."))
    #expect(refusal(400, #"{"error":"Email cannot be delivered to nomail.example, so the link would never arrive. Check the address for a typo."}"#) ==
        .show("Email cannot be delivered to nomail.example, so the link would never arrive. Check the address for a typo."))
    #expect(refusal(401, #"{"error":"Wrong password.","wrong_password":true}"#) == .show("Wrong password."))
    #expect(refusal(429, #"{"error":"This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours."}"#) ==
        .show("This account has asked for 2 emails in the last 24 hours, the most it can. Try again in about 24 hours."))
    #expect(refusal(503, #"{"error":"Email is not set up on this server yet, so no email can be sent."}"#) ==
        .show("Email is not set up on this server yet, so no email can be sent."))
    #expect(refusal(409, #"{"error":"There is no address waiting to be confirmed."}"#) ==
        .showAndCheckTheAccount("There is no address waiting to be confirmed."))
    #expect(refusal(401, #"{"error":"Please sign in."}"#) == .nothing)
    #expect(EmailAddressRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    #expect(EmailAddressRefusal.from(CancellationError()) == .nothing)
}
