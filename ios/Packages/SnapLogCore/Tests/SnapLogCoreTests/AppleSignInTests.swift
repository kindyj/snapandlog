import Foundation
import SnapLogCore
import Testing

// Sign in with Apple and deleting an account (issue #51): the server's answers read (AppleAnswers), the
// bodies as the server spells them, the nonce's claim, the name suggested from Apple's, the sign-up
// form, and what each refusal leads to.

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

// ---- the server's answers

@Test func theConfigSaysWhetherAppleIsOnAndAnOlderServerSaysNothing() throws {
    #expect(try decode(Config.self, ServerAnswers.configApple).apple)
    #expect(try !decode(Config.self, ServerAnswers.configNoApple).apple)
    // A server from before Sign in with Apple has no `apple`: off, and the rest still read.
    let older = try decode(Config.self, ServerAnswers.configFromAnOlderServer)
    #expect(!older.apple)
    #expect(older.signup == .invite)
}

@Test func aNonceAndTheClaimAppleCarriesForIt() throws {
    let nonce = try decode(AppleNonce.self, ServerAnswers.appleNonce)
    #expect(nonce.nonce == "1796771736.vhpGPlAthwrt6hYU8tk9WSaiooXJA7-eqquT4WKhMIw.dQhGWiYxKDMyoOErgiZjxFiEGDwAclLvBqJk5-H7yBE")
    #expect(nonce.expiresIn == 600)
    #expect(nonce.claim == ServerAnswers.appleNonceClaim)
    #expect(try decode(AppleNonce.self, ServerAnswers.deleteNonce).claim == ServerAnswers.deleteNonceClaim)
}

@Test func aSignInForAnAppleAccountNobodyHasIsASignUpToFinish() throws {
    let pending = try decode(AppleSignUpPending.self, ServerAnswers.appleNeedsSignUp)
    #expect(pending == AppleSignUpPending(
        signupToken: "AvClkjiyuJj19i1BPuqD371Tw65oGB22eaWLvYLjb-o", email: "pat@privaterelay.example", name: "Pat", expiresIn: 900
    ))
    #expect(try decode(AppleSignUpPending.self, ServerAnswers.appleNeedsSignUpNoName).name == "")
    // A signed-in answer is never read as one.
    #expect(throws: DecodingError.self) { try decode(AppleSignUpPending.self, ServerAnswers.appleSignedIn) }
    #expect(throws: DecodingError.self) {
        try decode(AppleSignUpPending.self, ServerAnswers.appleNeedsSignUp.replacingOccurrences(of: #""needs_signup":true"#, with: #""needs_signup":false"#))
    }
}

@Test func anAccountWithOnlyAppleHasNoPasswordAndItsAppleAccount() throws {
    let user = try decode(UserAnswer.self, ServerAnswers.meAppleOnly).user
    #expect(user.name == "Pat Apple")
    #expect(!user.hasPassword)
    #expect(user.google == nil)
    #expect(user.apple?.email == "pat@privaterelay.example")
    #expect(try decode(SignedIn.self, ServerAnswers.appleSignedIn).user == user)
    #expect(try decode(SignedIn.self, ServerAnswers.appleSignUpMade).token == ServerAnswers.token)
    // A server from before Sign in with Apple sends no `apple`.
    let older = ServerAnswers.me.replacingOccurrences(of: #""apple":null,"#, with: "")
    #expect(older != ServerAnswers.me)
    #expect(try decode(UserAnswer.self, older).user.apple == nil)
}

@Test func anAppleSignInTheServerCouldNotCheckEndsNothing() {
    let error = failure(401, ServerAnswers.appleFailed)
    #expect(error.kind == .appleFailed)
    #expect(error.message == "That Apple sign-in could not be checked. Sign in with Apple again.")
    // Only `true` says it, as for `wrong_password`.
    #expect(failure(401, #"{"error":"x","apple_failed":"yes"}"#).kind == .notSignedIn)
    #expect(failure(401, ServerAnswers.pleaseSignIn).kind == .notSignedIn)
    // A good sign-in to another Apple account at deletion is a plain refusal.
    #expect(failure(403, ServerAnswers.deleteWrongAccount).kind == .refused)
}

// ---- the bodies

@Test func theBodiesAreSpelledAsTheServerSpellsThem() throws {
    #expect(try json(AppleSignInBody(identityToken: "fake:pat:abc", nonce: "n.1", name: "Pat", authorizationCode: nil)) ==
        #"{"identity_token":"fake:pat:abc","name":"Pat","nonce":"n.1"}"#)
    // No name: left out, not null.
    #expect(try json(AppleSignInBody(identityToken: "t", nonce: "n", name: nil, authorizationCode: nil)) == #"{"identity_token":"t","nonce":"n"}"#)
    #expect(try json(AppleDeleteBody(identityToken: "t", nonce: "n", authorizationCode: nil)) == #"{"identity_token":"t","nonce":"n"}"#)
    // The code Apple gave, for the server to tell Apple when the account is deleted.
    #expect(try json(AppleSignInBody(identityToken: "t", nonce: "n", name: nil, authorizationCode: "c.1")) ==
        #"{"authorization_code":"c.1","identity_token":"t","nonce":"n"}"#)
    #expect(try json(AppleDeleteBody(identityToken: "t", nonce: "n", authorizationCode: "c.1")) ==
        #"{"authorization_code":"c.1","identity_token":"t","nonce":"n"}"#)
    #expect(try json(PasswordBody(password: "correct horse")) == #"{"password":"correct horse"}"#)
}

@Test func theSignUpFormSendsWhatThePageSends() throws {
    var form = AppleSignUpForm(name: " Pat ")
    form.code = "pancakes"
    form.adult = true
    form.consent = true
    #expect(try json(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: true)) ==
        #"{"adult":true,"consent_version":"2026-12-06","familyCode":"pancakes","health_consent":true,"name":" Pat ","signup_token":"tok"}"#)
    // Open sign-up asks no code and sends none; boxes not ticked are sent as false, for the server to refuse.
    form.adult = false
    form.consent = false
    #expect(try json(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: false)) ==
        #"{"adult":false,"consent_version":"2026-12-06","health_consent":false,"name":" Pat ","signup_token":"tok"}"#)
}

@Test func theCodeIsAskedForUnlessSignUpIsOpen() throws {
    #expect(AppleSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configApple)))
    #expect(AppleSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configClosed)))
    #expect(!AppleSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configOpen)))
}

@Test func anEmptyCodeIsNotSentAndTheCursorGoesToIt() {
    // The name may be left empty (#336; AccountRenameTests.swift): only the code holds the form up.
    var form = AppleSignUpForm(name: "Pat")
    #expect(form.missing(askingForTheCode: true) == .code)
    #expect(form.missing(askingForTheCode: false) == nil)
    form.code = "x"
    #expect(form.missing(askingForTheCode: true) == nil)
}

// ---- names

@Test func aNameFieldKeepsThirtyUTF16CodeUnitsOfWholeCharacters() {
    #expect(AccountName.limited("Pat") == "Pat")
    let thirty = String(repeating: "a", count: 30)
    #expect(AccountName.limited(thirty) == thirty)
    #expect(AccountName.limited(thirty + "b") == thirty)
    // An apple is two UTF-16 code units: 29 letters and it make 31, so it goes whole.
    #expect(AccountName.limited(String(repeating: "a", count: 29) + "\u{1F34E}") == String(repeating: "a", count: 29))
    #expect(AccountName.limited(String(repeating: "a", count: 28) + "\u{1F34E}") == String(repeating: "a", count: 28) + "\u{1F34E}")
    // A flag is one character of four code units.
    #expect(AccountName.limited(String(repeating: "b", count: 27) + "\u{1F1EC}\u{1F1E7}") == String(repeating: "b", count: 27))
}

@Test func theSuggestedNameIsTheGivenNameTrimmedAndCut() {
    #expect(AppleName.suggestion(givenName: "Pat") == "Pat")
    #expect(AppleName.suggestion(givenName: "  Pat\n") == "Pat")
    #expect(AppleName.suggestion(givenName: nil) == nil)
    #expect(AppleName.suggestion(givenName: "") == nil)
    #expect(AppleName.suggestion(givenName: " \u{3000} ") == nil) // an ideographic space is white space to trim()
    #expect(AppleName.suggestion(givenName: String(repeating: "x", count: 40)) == String(repeating: "x", count: 30))
    // Cut at 30, then the space left at the end trimmed, as the server would.
    #expect(AppleName.suggestion(givenName: String(repeating: "y", count: 29) + " Smith") == String(repeating: "y", count: 29))
}

// ---- refusals

@Test func eachSignUpRefusalLeadsWhereItShould() {
    #expect(AppleSignUpRefusal.from(failure(400, ServerAnswers.signUpNoAdult)) ==
        .show("Tick the box to say you are 18 or older. Snap and Log is for adults only."))
    #expect(AppleSignUpRefusal.from(failure(400, ServerAnswers.signUpNoConsent)) ==
        .show("Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."))
    #expect(AppleSignUpRefusal.from(failure(403, ServerAnswers.signUpWrongCode)) == .show("That invite code is not right."))
    #expect(AppleSignUpRefusal.from(failure(429, ServerAnswers.signUpFull)) == .show("Sign-ups are full for today. Try again tomorrow."))
    #expect(AppleSignUpRefusal.from(failure(409, ServerAnswers.signUpNameTaken)) == .showAndCheckTheWording("That name is taken."))
    #expect(AppleSignUpRefusal.from(failure(409, ServerAnswers.signUpOldConsent)) ==
        .showAndCheckTheWording("The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."))
    #expect(AppleSignUpRefusal.from(failure(410, ServerAnswers.signUpExpired)) == .startAgain("That took too long. Sign in with Apple again."))
    #expect(AppleSignUpRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    #expect(AppleSignUpRefusal.from(StaleAnswer()) == .nothing)
    #expect(AppleSignUpRefusal.from(CancellationError()) == .nothing)
}

@Test func eachAccountChoosesTheWayTheServerTakes() throws {
    #expect(AccountDeletion.way(for: try decode(UserAnswer.self, ServerAnswers.meAppleOnly).user) == .apple)
    #expect(AccountDeletion.way(for: try decode(UserAnswer.self, ServerAnswers.me).user) == .password)
    // A password and Google: the password, as the server asks.
    #expect(AccountDeletion.way(for: try decode(UserAnswer.self, ServerAnswers.meEveryField).user) == .password)
    let admin = ServerAnswers.meAppleOnly.replacingOccurrences(of: #""role":"user""#, with: #""role":"admin""#)
    #expect(AccountDeletion.way(for: try decode(UserAnswer.self, admin).user) == .admin)
    let googleOnly = ServerAnswers.meAppleOnly.replacingOccurrences(of: #""google":null,"apple":{"email":"pat@privaterelay.example"}"#, with: #""google":{"email":"pat@gmail.example"},"apple":null"#)
    #expect(AccountDeletion.way(for: try decode(UserAnswer.self, googleOnly).user) == .google)
}

@Test func anAccountTheAppCannotAskAboutIsOfferedEveryWay() throws {
    // "Update the app" after a launch: GET /api/me was refused as too old.
    #expect(AccountDeletion.ways(for: nil) == [.password, .apple, .google])
    #expect(AccountDeletion.ways(for: nil).map(AccountDeletion.choice) ==
        ["Delete with my password…", "Delete with Apple…", "Delete with Google…"])
    // Known: the one way the server takes.
    #expect(AccountDeletion.ways(for: try decode(UserAnswer.self, ServerAnswers.meAppleOnly).user) == [.apple])
    #expect(AccountDeletion.ways(for: try decode(UserAnswer.self, ServerAnswers.me).user) == [.password])
}

@Test func eachDeletionRefusalLeadsWhereItShould() {
    #expect(AccountDeletion.refusal(for: failure(403, ServerAnswers.deleteWrongAccount)) ==
        .show("That is not the Apple account linked to this one. Nothing was deleted."))
    #expect(AccountDeletion.refusal(for: failure(401, ServerAnswers.appleFailed)) ==
        .show("That Apple sign-in could not be checked. Sign in with Apple again."))
    #expect(AccountDeletion.refusal(for: failure(401, ServerAnswers.wrongPassword)) == .show("Wrong password."))
    #expect(AccountDeletion.refusal(for: failure(409, ServerAnswers.deleteHasPassword)) ==
        .showAndCheckTheAccount("This account has a password. Confirm with your password instead."))
    #expect(AccountDeletion.refusal(for: failure(409, ServerAnswers.deleteNoPassword)) ==
        .showAndCheckTheAccount("This account has no password. Confirm with Apple instead."))
    #expect(AccountDeletion.refusal(for: failure(401, ServerAnswers.pleaseSignIn)) == .nothing)
    #expect(AccountDeletion.refusal(for: StaleAnswer()) == .nothing)
    #expect(AccountDeletion.refusal(for: APIError.noConnection) == .show("No connection to the server."))
}
