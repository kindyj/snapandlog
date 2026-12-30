import Foundation
import SnapLogCore
import Testing

// Making an account with a password and "Forgot password?" (#31, A1): the server's answers read
// (SignUpAnswers), the bodies as the server spells them, what holds the form back as Safari holds the
// page's, and the words. Where no JavaScript test covers the words (`noEmailWarning`, the notice after a
// sign-up with an address, `viewForgot`'s), the expected values were read from Node running the code cut
// out of public/app.js.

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

private func boxes(adult: Bool, consent: Bool) -> ConsentForm {
    let wording = try! decode(Config.self, ServerAnswers.configMail).consent
    var form = ConsentForm(wording: wording)
    form.adult = adult
    form.consent = consent
    return form
}

private func filled() -> PasswordSignUpForm {
    var form = PasswordSignUpForm()
    form.name = " Pat "
    form.password = "longenough"
    form.code = "pancakes"
    return form
}

// ---- the server's answers

@Test func theConfigSaysWhetherTheAddressAndTheCodeAreAskedFor() throws {
    let invite = try decode(Config.self, ServerAnswers.configMail)
    #expect(PasswordSignUpForm.asksForTheEmail(invite))
    #expect(PasswordSignUpForm.asksForTheCode(invite))
    let open = try decode(Config.self, ServerAnswers.configOpenMail)
    #expect(PasswordSignUpForm.asksForTheEmail(open))
    #expect(!PasswordSignUpForm.asksForTheCode(open))
    // Closed (no invite code set) still asks for one, as the page does, and the server refuses it.
    #expect(PasswordSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configClosed)))
    #expect(!PasswordSignUpForm.asksForTheEmail(try decode(Config.self, ServerAnswers.configClosed)))
}

@Test func aSignUpsAnswerIsTheAccountAndTheToken() throws {
    let made = try decode(SignedIn.self, ServerAnswers.registerMade)
    #expect(made.user.name == "Pat")
    #expect(made.user.hasPassword)
    #expect(made.user.email == nil)
    #expect(!made.user.needsConsent)
    #expect(made.token == ServerAnswers.token)
    let withEmail = try decode(SignedIn.self, ServerAnswers.registerMadeWithEmail)
    #expect(withEmail.user.email?.address == "sam@example.com")
    #expect(withEmail.user.email?.confirmed == false)
    let open = try decode(SignedIn.self, ServerAnswers.registerOpenWithEmail)
    #expect(open.user.aiNeedsEmail)
    #expect(open.user.ai?.left == 3)
}

@Test func eachRefusalIsTheServersSentenceAndAConflictChecksTheWording() {
    for (status, body) in [
        (400, ServerAnswers.registerNoAdult), (400, ServerAnswers.registerNoConsent), (403, ServerAnswers.registerWrongCode),
        (400, ServerAnswers.registerBlankName), (400, ServerAnswers.registerBadEmail), (400, ServerAnswers.registerNoMailDomain),
        (429, ServerAnswers.registerFull),
    ] {
        let error = failure(status, body)
        #expect(PasswordSignUpRefusal.from(error) == .show(error.message))
    }
    #expect(PasswordSignUpRefusal.from(failure(409, ServerAnswers.registerNameTaken)) == .showAndCheckTheWording("That name is taken."))
    #expect(PasswordSignUpRefusal.from(failure(409, ServerAnswers.registerOldConsent)) ==
        .showAndCheckTheWording("The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."))
    #expect(PasswordSignUpRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    #expect(PasswordSignUpRefusal.from(CancellationError()) == .nothing)
    #expect(PasswordSignUpRefusal.from(StaleAnswer()) == .nothing)
}

// ---- the body

@Test func theBodyIsWhatThePageSends() throws {
    let form = filled()
    #expect(try json(form.body(boxes: boxes(adult: true, consent: true), askingForTheCode: true, withEmail: false)) ==
        #"{"adult":true,"consent_version":"2026-12-06","familyCode":"pancakes","health_consent":true,"name":" Pat ","password":"longenough"}"#)
    // Open sign-up sends no code; boxes not ticked are sent as false, for the server to refuse.
    #expect(try json(form.body(boxes: boxes(adult: false, consent: false), askingForTheCode: false, withEmail: false)) ==
        #"{"adult":false,"consent_version":"2026-12-06","health_consent":false,"name":" Pat ","password":"longenough"}"#)
}

@Test func theAddressIsSentTrimmedOnlyWhenOfferedAndTyped() throws {
    var form = filled()
    form.email = " \u{A0}Sam@Example.com\n"
    let ticked = boxes(adult: true, consent: true)
    #expect(form.body(boxes: ticked, askingForTheCode: true, withEmail: true).email == "Sam@Example.com")
    // Not offered (the server sends no email): never sent, whatever the field held.
    #expect(form.body(boxes: ticked, askingForTheCode: true, withEmail: false).email == nil)
    // Spaces alone are nothing typed: `withEmail && email.value.trim()`.
    form.email = "   "
    #expect(form.body(boxes: ticked, askingForTheCode: true, withEmail: true).email == nil)
    form.email = ""
    #expect(try json(form.body(boxes: ticked, askingForTheCode: false, withEmail: true)) ==
        #"{"adult":true,"consent_version":"2026-12-06","health_consent":true,"name":" Pat ","password":"longenough"}"#)
    #expect(try json(PasswordSignUpBody(
        name: "Sam", password: "longenough", adult: true, healthConsent: true, consentVersion: "v", familyCode: nil, email: "sam@example.com"
    )) == #"{"adult":true,"consent_version":"v","email":"sam@example.com","health_consent":true,"name":"Sam","password":"longenough"}"#)
}

@Test func aNewWordingIsShownAndItsBoxUntickedBeforeTheNextBody() throws {
    var ticked = boxes(adult: true, consent: true)
    let fresh = try decode(Config.Consent.self, #"{"version":"2026-12-09","text":"I agree to a new wording."}"#)
    let changed = ticked.show(fresh)
    #expect(changed)
    let body = filled().body(boxes: ticked, askingForTheCode: true, withEmail: false)
    #expect(body.adult)
    #expect(!body.healthConsent)
    #expect(body.consentVersion == "2026-12-09")
}

// ---- what holds the form back

@Test func emptyRequiredFieldsAreNotSentAndTheCursorGoesToTheFirst() {
    var form = PasswordSignUpForm()
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .empty(.name))
    form.name = "Pat"
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .empty(.password))
    form.password = "longenough"
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .empty(.code))
    #expect(form.hold(askingForTheCode: false, withEmail: true) == nil)
    form.code = "x"
    #expect(form.hold(askingForTheCode: true, withEmail: true) == nil)
    // A name of spaces is sent, as Safari sends it, and the server says it shows as blank.
    form.name = "   "
    #expect(form.hold(askingForTheCode: true, withEmail: true) == nil)
    // The address is never required: nothing, or spaces alone, is no address.
    form.email = "  "
    #expect(form.hold(askingForTheCode: true, withEmail: true) == nil)
}

@Test func aPasswordUnderEightIsHeldBackInWebKitsWords() {
    var form = filled()
    #expect(PasswordSignUpForm.passwordTooShort == "Use at least 8 characters")
    form.password = "1234567"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == .say("Use at least 8 characters", .password))
    form.password = "12345678"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == nil)
    // Counted in Unicode code points, as the server counts it (zod's `min(8)`): four emoji are eight
    // UTF-16 units, which WebKit's `minlength` would let through, but four code points, which the server
    // refuses, so they are held here; eight emoji pass; seven ASCII letters and an accent that combines
    // are eight code points, and pass.
    form.password = "😀😀😀😀"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == .say("Use at least 8 characters", .password))
    form.password = "😀😀😀😀😀😀😀"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == .say("Use at least 8 characters", .password))
    form.password = "😀😀😀😀😀😀😀😀"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == nil)
    form.password = "abcdefe\u{301}"
    #expect(form.hold(askingForTheCode: true, withEmail: false) == nil)
    // Before the address and the code: the page's order of fields.
    form.password = "short"
    form.email = "pat at example"
    form.code = ""
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .say("Use at least 8 characters", .password))
}

@Test func anAddressThatIsNotOneIsHeldBackInWebKitsWordsOnlyWhenOffered() {
    var form = filled()
    form.email = "pat at example"
    #expect(EmailField.notAnAddress == "Enter an email address")
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .say("Enter an email address", .email))
    // Not offered (the server sends no email): the field is not there, so nothing is checked or sent.
    #expect(form.hold(askingForTheCode: true, withEmail: false) == nil)
    // Before the code.
    form.code = ""
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .say("Enter an email address", .email))
    form.email = " pat@example.com "
    #expect(form.hold(askingForTheCode: true, withEmail: true) == .empty(.code))
}

@Test func anAddressIsCheckedAsSafariChecksTypeEmail() {
    for good in [
        "pat@example.com", "a@b", "first.last+tag@sub.example.co.uk", "PAT@EXAMPLE.COM", "x@1.2.3.4",
        // The standard's pattern lets a dot lead or two dots meet before the `@`; the server refuses these.
        ".pat@example.com", "pat..x@example.com", "!#$%&'*+/=?^_`{|}~-@example.com",
        "pat@" + String(repeating: "a", count: 63) + ".com", "pat@a-b.com",
    ] {
        #expect(EmailField.isAddress(good), "\(good)")
    }
    for bad in [
        "", "pat", "pat at example", "@example.com", "pat@", "pat@@example.com", "pat@exa@mple.com",
        "pat@-example.com", "pat@example-.com", "pat@example..com", "pat@example.com.", "pat@.example.com",
        "pat@" + String(repeating: "a", count: 64) + ".com", "pät@example.com", "pat@exämple.com",
        "pat (Pat)@example.com", "pat@example.com ", "pat@ex_ample.com", "\"pat\"@example.com",
    ] {
        #expect(!EmailField.isAddress(bad), "\(bad)")
    }
}

@Test func anAddressFieldsValueIsWhatSafariHoldsAndSends() {
    // Line breaks taken out anywhere, ASCII white space cut from the ends.
    #expect(EmailField.value(" \t pat@exa\nmple.com\r\n\u{0C}") == "pat@example.com")
    #expect(EmailField.value(" \t\n\r\u{0C}") == "")
    // A no-break space is not ASCII white space: Safari keeps it, and the address is then not one.
    #expect(EmailField.value("\u{A0}pat@example.com") == "\u{A0}pat@example.com")
    #expect(EmailField.mismatch("\u{A0}pat@example.com"))
    #expect(!EmailField.mismatch("   "))
    #expect(!EmailField.mismatch(" pat@example.com\n"))
    #expect(EmailField.sent(" pat@example.com\n") == "pat@example.com")
}

@Test func anAddressFieldKeeps254UTF16CodeUnits() {
    let long = String(repeating: "a", count: 250) + "@b.co"
    #expect(EmailField.limited(long).utf16.count == 254)
    #expect(EmailField.limited(String(repeating: "a", count: 253) + "😀") == String(repeating: "a", count: 253))
    #expect(EmailField.limited("pat@example.com") == "pat@example.com")
}

// ---- the words

@Test func theLineUnderTheAddressIsThePagesNoEmailWarning() throws {
    let invite = try decode(Config.self, ServerAnswers.configMail)
    #expect(PasswordSignUpForm.emailNote(invite) ==
        "Without a confirmed email address, a forgotten password cannot be reset. It is used only to send links: one to confirm it, and one to reset your password if you ask.")
    let open = try decode(Config.self, ServerAnswers.configOpenMail)
    #expect(PasswordSignUpForm.emailNote(open) ==
        "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used. It is used only to send links: one to confirm it, and one to reset your password if you ask.")
    let openGoogle = try decode(Config.self, ServerAnswers.configOpenMail.replacingOccurrences(of: #""google":false"#, with: #""google":true"#))
    #expect(PasswordSignUpForm.emailNote(openGoogle) ==
        "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used unless a Google account is linked. It is used only to send links: one to confirm it, and one to reset your password if you ask.")
    // Google changes nothing while the code is asked for.
    let inviteGoogle = try decode(Config.self, ServerAnswers.configMail.replacingOccurrences(of: #""google":false"#, with: #""google":true"#))
    #expect(PasswordSignUpForm.emailNote(inviteGoogle) == PasswordSignUpForm.emailNote(invite))
}

@Test func todaySaysWhereTheLinkWentOrThatItCouldNotBeSent() throws {
    var form = filled()
    form.email = " sam@example.com "
    let sent = form.body(boxes: boxes(adult: true, consent: true), askingForTheCode: true, withEmail: true)
    let made = try decode(SignedIn.self, ServerAnswers.registerMadeWithEmail)
    #expect(PasswordSignUpForm.notice(after: PasswordSignedUp(user: made.user, emailSent: true), sent: sent) ==
        "A link is on its way to sam@example.com; it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder.")
    let kept = try decode(SignedIn.self, ServerAnswers.registerMadeLinkNotSent)
    let notSent = #"Your email address is saved, but no link can be sent just now: too many emails have been asked for. Press "Send the link again" in Settings later."#
    #expect(PasswordSignUpForm.notice(after: PasswordSignedUp(user: kept.user, emailSent: false), sent: sent) == notSent)
    // `answer.email_sent ? ... : ...`: an answer that does not say is not sent.
    #expect(PasswordSignUpForm.notice(after: PasswordSignedUp(user: kept.user, emailSent: nil), sent: sent) == notSent)
    // No address given: nothing is said.
    let none = filled().body(boxes: boxes(adult: true, consent: true), askingForTheCode: true, withEmail: true)
    let plain = try decode(SignedIn.self, ServerAnswers.registerMade)
    #expect(PasswordSignUpForm.notice(after: PasswordSignedUp(user: plain.user, emailSent: nil), sent: none) == nil)
}

@Test func theNoteUnderApplesButtonSaysWhatItsSignUpAsks() {
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: true, apple: true, google: false) ==
        "After you continue with Apple, you will be asked for a name and the invite code, and to tick two boxes.")
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: false, apple: true, google: false) ==
        "After you continue with Apple, you will be asked for a name, and to tick two boxes.")
}

// ---- forgot password

@Test func forgotPasswordSendsTheAddressTrimmed() throws {
    #expect(try json(ForgotPassword.body("  sam@example.com\t")) == #"{"email":"sam@example.com"}"#)
    // The answer is the same whether or not the address is on an account; its refusals are the server's.
    #expect(try decode([String: Bool].self, ServerAnswers.forgotTaken) == ["ok": true])
    #expect(failure(400, ServerAnswers.forgotNotAnAddress).message == "That is not an email address.")
    let tooMany = failure(429, ServerAnswers.forgotTooMany)
    #expect(tooMany.kind == .tooMany)
    #expect(tooMany.message == "A lot of emails have been asked for from your network in the last hour. Try again in an hour.")
    #expect(failure(503, ServerAnswers.forgotMailOff).message == "Email is not set up on this server yet, so no email can be sent.")
}

@Test func forgotPasswordHoldsBackNoAddressAndOneThatIsNot() {
    #expect(ForgotPassword.hold("") == .empty(.email))
    #expect(ForgotPassword.hold("  \n") == .empty(.email))
    #expect(ForgotPassword.hold("sam") == .say("Enter an email address", .email))
    #expect(ForgotPassword.hold(" sam@example.com ") == nil)
}

@Test func forgotPasswordsWordsAreThePages() {
    #expect(ForgotPassword.sent(to: "sam@example.com") ==
        "If sam@example.com is confirmed on an account here, an email with a link to choose a new password is on its way. It can take a minute or two; look in your spam folder too. The link works once, for 1 hour. If one came in the last hour and you have not used it, use the newest: while it works, a new one may not be sent. Once it has run out, ask again.")
    #expect(ForgotPassword.intro == "Type the email address you confirmed on your account, and we will email it a link to choose a new password.")
    // ---- not in the page: an Apple account has no password either, and with Google off for the app a
    // Google account signs in on the website only.
    #expect(ForgotPassword.noPassword(apple: true, google: true) ==
        "Only an account with a confirmed email address can be reset this way. An account made with Google or Apple has no password: sign in with Google or Apple.")
    #expect(ForgotPassword.noPassword(apple: false, google: true) ==
        "Only an account with a confirmed email address can be reset this way. An account made with Google has no password: sign in with Google.")
    #expect(ForgotPassword.noPassword(apple: false, google: false) ==
        "Only an account with a confirmed email address can be reset this way. An account made with Google has no password: sign in with Google on the website.")
    #expect(ForgotPassword.noPassword(apple: true, google: false) ==
        "Only an account with a confirmed email address can be reset this way. An account made with Google or Apple has no password: sign in with Google on the website, or with Apple here.")
}

/// The page's words under the name on its sign-up forms, on every sign-up form here.
@Test func theNameNeedNotBeRealOnEverySignUpForm() {
    #expect(SignUpName.note == "It does not have to be your real name.")
}
