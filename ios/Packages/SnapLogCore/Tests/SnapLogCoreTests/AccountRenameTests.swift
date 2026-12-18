import Foundation
import SnapLogCore
import Testing

// A name left empty at an Apple sign-up, and changing the account's name in Settings (#336): the
// server's answers read (RenameAnswers), the body as the server spells it, the form, and the refusals.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

private func failure(_ status: Int, _ body: String) -> APIError {
    APIError.from(status: status, body: Data(body.utf8), retryAfter: nil)!
}

// ---- the Apple sign-up

@Test func anAppleSignUpGoesOnWithTheNameLeftEmpty() throws {
    var form = AppleSignUpForm(name: "")
    #expect(form.missing(askingForTheCode: true) == .code, "only the code holds it up")
    #expect(form.missing(askingForTheCode: false) == nil)
    form.code = "pancakes"
    #expect(form.missing(askingForTheCode: true) == nil)
    // Sent as typed: empty, or only white space, which the server takes as left empty too.
    #expect(try json(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: true)) ==
        #"{"adult":false,"consent_version":"2026-12-06","familyCode":"pancakes","health_consent":false,"name":"","signup_token":"tok"}"#)
    form.name = "  "
    #expect(form.missing(askingForTheCode: true) == nil)
    #expect(try json(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: false)).contains(#""name":"  ""#))
}

@Test func theMadeUpNameIsTheAccountsName() throws {
    // Apple gave no name: the field starts empty, and the server makes one up.
    let pending = try decode(AppleSignUpPending.self, ServerAnswers.appleNeedsSignUpNoGivenName)
    #expect(pending.name == "")
    #expect(AppleSignUpForm(name: pending.name).missing(askingForTheCode: false) == nil)
    let made = try decode(SignedIn.self, ServerAnswers.appleSignUpMadeUpName)
    #expect(made.user.name == "Member 4821")
    #expect(made.token == ServerAnswers.token)
    #expect(!made.user.hasPassword)
}

// ---- renaming

@Test func theRenameBodyCarriesThePasswordOnlyWhenAsked() throws {
    var form = AccountRenameForm()
    form.name = " Pat Lee "
    form.password = "typed but not asked for"
    #expect(try json(form.body(askingForThePassword: false)) == #"{"name":" Pat Lee "}"#)
    form.password = "correct horse"
    #expect(try json(form.body(askingForThePassword: true)) == #"{"name":" Pat Lee ","password":"correct horse"}"#)
}

@Test func thePasswordIsAskedForWheneverTheAccountHasOne() throws {
    #expect(!AccountRenameForm.asksForThePassword(try decode(UserAnswer.self, ServerAnswers.meAppleOnly).user))
    #expect(AccountRenameForm.asksForThePassword(try decode(UserAnswer.self, ServerAnswers.me).user))
    #expect(AccountRenameForm.asksForThePassword(try decode(UserAnswer.self, ServerAnswers.meEveryFieldWithASeat).user))
}

@Test func anEmptyNameOrPasswordIsNotSentAndTheCursorGoesToIt() {
    var form = AccountRenameForm()
    #expect(form.missing(askingForThePassword: true) == .name)
    form.name = " \u{3000}\n"
    #expect(form.missing(askingForThePassword: false) == .name, "white space only, as trim() sees it")
    form.name = "Pat"
    #expect(form.missing(askingForThePassword: false) == nil)
    #expect(form.missing(askingForThePassword: true) == .password)
    form.password = "x"
    #expect(form.missing(askingForThePassword: true) == nil)
}

@Test func aNewNameIsTheAccountsAndSaidAsThePageSaysIt() throws {
    let renamed = try decode(UserAnswer.self, ServerAnswers.renamed).user
    #expect(renamed.name == "Sam Lee")
    #expect(AccountRenameForm.done(renamed) == "Your name is now Sam Lee.")
    let withPassword = try decode(UserAnswer.self, ServerAnswers.renamedWithPassword).user
    #expect(withPassword.name == "Sammy")
    #expect(AccountRenameForm.done(withPassword) == "Your name is now Sammy. Sign in with it from now on.")
}

@Test func eachRenameRefusalIsShownAndAnEndedSessionIsNot() {
    #expect(AccountRenameRefusal.from(failure(409, ServerAnswers.renameTaken)) == .show("That name is taken."))
    #expect(AccountRenameRefusal.from(failure(400, ServerAnswers.renameBlank)) ==
        .show("That name shows as blank. Use at least one letter, number, symbol or emoji."))
    #expect(AccountRenameRefusal.from(failure(400, ServerAnswers.renameTooLong)) == .show("A name can be at most 30 characters."))
    // A wrong password ends nothing: it is said on the card.
    let wrong = failure(401, ServerAnswers.wrongPassword)
    #expect(wrong.kind == .wrongPassword)
    #expect(AccountRenameRefusal.from(wrong) == .show("Wrong password."))
    #expect(AccountRenameRefusal.from(failure(429, #"{"error":"Too many tries. Wait 15 minutes."}"#)) == .show("Too many tries. Wait 15 minutes."))
    // The account's daily cap on tries at a new name, in the server's words.
    let capped = failure(429, ServerAnswers.renameCapped)
    #expect(capped.kind == .tooMany)
    #expect(AccountRenameRefusal.from(capped) ==
        .show("You have tried to change your name 3 times today, which is the most for one day. You can try again after 00:00 UTC."))
    #expect(AccountRenameRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    // The session over: the app is already on sign-in.
    #expect(AccountRenameRefusal.from(failure(401, ServerAnswers.pleaseSignIn)) == .nothing)
    #expect(AccountRenameRefusal.from(StaleAnswer()) == .nothing)
    #expect(AccountRenameRefusal.from(CancellationError()) == .nothing)
}
