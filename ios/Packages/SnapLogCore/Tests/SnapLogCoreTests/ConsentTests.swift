import Foundation
import SnapLogCore
import Testing

// "Before you go on" (issue #335): the server's answers read (ConsentAnswers), the body as the server
// spells it, a new wording shown with its box unticked, what each refusal leads to, and what is said
// after a 409.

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

/// The consent in force, as /api/config gives it (cut short).
private func inForce() throws -> Config.Consent {
    try decode(Config.self, ServerAnswers.configApple).consent
}

// ---- the server's answers

@Test func anAccountAskedForTheConsentInForceSaysSoUntilItAgrees() throws {
    let asked = try decode(UserAnswer.self, ServerAnswers.meNeedsConsent).user
    #expect(asked.needsConsent)
    #expect(asked.healthConsent?.version == "2026-01-01")
    // It signs in only with Apple, so cannot agree on the website; Settings deletes it with Apple.
    #expect(!asked.hasPassword)
    #expect(AccountDeletion.way(for: asked) == .apple)

    let agreed = try decode(UserAnswer.self, ServerAnswers.consentAgreed).user
    #expect(!agreed.needsConsent)
    #expect(agreed.healthConsent?.version == "2026-12-06")
    #expect(agreed.id == asked.id)
}

// ---- the form

@Test func theConsentFormSendsWhatThePageSends() throws {
    var form = ConsentForm(wording: try inForce())
    // Neither box ticked yet: both are sent as false, for the server to refuse in its words.
    #expect(try json(form.body) == #"{"adult":false,"consent_version":"2026-12-06","health_consent":false}"#)
    form.adult = true
    form.consent = true
    #expect(try json(form.body) == #"{"adult":true,"consent_version":"2026-12-06","health_consent":true}"#)
    #expect(form.body == ConsentBody(adult: true, healthConsent: true, consentVersion: "2026-12-06"))
}

@Test func aNewWordingIsShownWithItsBoxUnticked() throws {
    var form = ConsentForm(wording: try inForce())
    form.adult = true
    form.consent = true

    // The same wording again: nothing changes.
    let same = form.show(try inForce())
    #expect(!same)
    #expect(form.consent)

    // A new version: its words are shown, its box is unticked, and the 18-or-older box stays.
    let fresh = try decode(Config.Consent.self, #"{"version":"2026-12-09","text":"I agree to a new wording."}"#)
    let changed = form.show(fresh)
    #expect(changed)
    #expect(form.wording == fresh)
    #expect(!form.consent)
    #expect(form.adult)
    #expect(form.body.consentVersion == "2026-12-09")

    // New words under the same version are new words all the same.
    form.consent = true
    let reworded = form.show(try decode(Config.Consent.self, #"{"version":"2026-12-09","text":"I agree to other words."}"#))
    #expect(reworded)
    #expect(!form.consent)
}

// ---- refusals

@Test func eachConsentRefusalLeadsWhereItShould() {
    #expect(ConsentRefusal.from(failure(400, ServerAnswers.consentNoAdult)) ==
        .show("Tick the box to say you are 18 or older. Snap and Log is for adults only."))
    #expect(ConsentRefusal.from(failure(400, ServerAnswers.consentNoConsent)) ==
        .show("Tick the box to agree to the collection of your health data. The app cannot keep your meals and weight without it."))
    #expect(ConsentRefusal.from(failure(409, ServerAnswers.consentOldWording)) ==
        .showAndCheckTheWording("The wording you agreed to has changed since this page was opened. Reload the page, read it again, and tick the box."))
    #expect(ConsentRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    // The session ended: the app is already on sign-in.
    #expect(ConsentRefusal.from(failure(401, ServerAnswers.pleaseSignIn)) == .nothing)
    #expect(ConsentRefusal.from(StaleAnswer()) == .nothing)
    #expect(ConsentRefusal.from(CancellationError()) == .nothing)
}

@Test func afterA409TheAppNeverSaysToReloadAPageWhenItCannotTellWhy() {
    let oldWording = failure(409, ServerAnswers.consentOldWording).message
    let nameTaken = failure(409, ServerAnswers.signUpNameTaken).message
    #expect(oldWording.contains("Reload the page"))

    // A new wording, shown: the app's own sentence.
    #expect(ConsentForm.afterConflict(oldWording, .changed) == ConsentForm.newWording)
    // The wording shown is in force, so the 409 was about something else: its own words ("Finish
    // signing up", a name taken).
    #expect(ConsentForm.afterConflict(nameTaken, .unchanged) == "That name is taken.")
    // /api/config could not be fetched: whatever the 409 was, a sentence true in the app, which says
    // what to do.
    for server in [oldWording, nameTaken] {
        #expect(ConsentForm.afterConflict(server, .failed) == ConsentForm.wordingNotChecked)
    }
    for said in [ConsentForm.newWording, ConsentForm.wordingNotChecked] {
        #expect(!said.contains("page"))
    }
    #expect(ConsentForm.wordingNotChecked.hasSuffix("Check your connection, then try again."))
}
