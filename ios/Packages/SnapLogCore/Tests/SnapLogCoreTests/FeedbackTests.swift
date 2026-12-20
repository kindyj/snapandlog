import Foundation
import SnapLogCore
import Testing

// Settings' "Send feedback" card (`feedbackCard` in public/app.js): what the field holds, the check
// before sending, what the card says after an answer, and the server's answers read (SettingsAnswers).

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

private func failure(_ status: Int, _ body: String) -> APIError {
    APIError.from(status: status, body: Data(body.utf8), retryAfter: nil)!
}

@Test func theFeedbackFieldHoldsTwoThousandCodeUnitsAndNeverSplitsACharacter() {
    let full = String(repeating: "a", count: 2000)
    #expect(FeedbackForm.limited(full) == full)
    #expect(FeedbackForm.limited(full + "b") == full)
    #expect(FeedbackForm.limited("") == "")
    // An emoji is two code units: one that would end past 2,000 is left out whole.
    let almost = String(repeating: "a", count: 1999)
    #expect(FeedbackForm.limited(almost + "😀") == almost)
    #expect(FeedbackForm.limited(String(repeating: "a", count: 1998) + "😀b") == String(repeating: "a", count: 1998) + "😀")
    // A flag is two regional indicators, four code units, one character: kept or left out whole.
    #expect(FeedbackForm.limited(String(repeating: "a", count: 1997) + "🇺🇸") == String(repeating: "a", count: 1997))
    #expect(FeedbackForm.limited(String(repeating: "a", count: 1996) + "🇺🇸") == String(repeating: "a", count: 1996) + "🇺🇸")
    // Line breaks as the page's value has them: CR LF and a lone CR are each one LF, and count as one.
    #expect(FeedbackForm.limited("one\r\ntwo\rthree\n") == "one\ntwo\nthree\n")
    #expect(FeedbackForm.limited(String(repeating: "\r\n", count: 2001)) == String(repeating: "\n", count: 2000))

    var form = FeedbackForm()
    form.text = full + "more"
    #expect(form.text == full, "the field took more than 2,000")
}

@Test func anEmptyMessageIsNotSentAndSaysWriteAMessageFirst() throws {
    for blank in ["", "   ", "\n\t ", "\u{00A0}\u{3000}"] {
        var form = FeedbackForm()
        form.text = blank
        #expect(form.send() == nil, "\(Array(blank.unicodeScalars))")
        #expect(form.error == "Write a message first.")
        #expect(form.text == blank, "what was typed is kept")
    }
    // Not white space to JavaScript's trim, so sent: the server refuses it in the same words.
    var invisible = FeedbackForm()
    invisible.text = "\u{200B}"
    #expect(invisible.send() == FeedbackBody(message: "\u{200B}"))
    #expect(failure(400, ServerAnswers.feedbackBlank).message == "Write a message first.")
}

@Test func aMessageIsSentAsTypedAndOnceTakenTheFieldEmptiesWithTheThanks() throws {
    var form = FeedbackForm()
    form.text = "  The barcode button is hard to find.\n"
    // Called first: #require would make the call on an immutable copy of the form.
    let sent = form.send()
    let body = try #require(sent)
    #expect(try json(body) == #"{"message":"  The barcode button is hard to find.\n"}"#, "not as typed")
    #expect(form.error == nil)
    form.wasSent()
    #expect(form.text == "")
    #expect(form.sent)
    #expect(form.error == nil)
}

@Test func aRefusalIsSaidWithTheMessageKeptAndTheThanksStaysAsOnThePage() throws {
    var form = FeedbackForm()
    form.text = "first"
    _ = form.send()
    form.wasSent()

    // Sent again: refused in the server's words, what was typed kept, and the thanks still shown.
    form.text = "one more"
    _ = form.send()
    form.wasRefused(failure(429, ServerAnswers.feedbackTooMany))
    #expect(form.error == "You have sent 5 messages in the last 24 hours, the most an account can. Please try again tomorrow.")
    #expect(form.text == "one more")
    #expect(form.sent)

    form.wasRefused(failure(400, ServerAnswers.feedbackTooLong))
    #expect(form.error == "A message can be at most 2,000 characters. Yours is 2,001.")
    form.wasRefused(APIError.noConnection)
    #expect(form.error == "No connection to the server.")

    // Empty: said, and the thanks stays.
    form.text = ""
    #expect(form.send() == nil)
    #expect(form.error == "Write a message first.")
    #expect(form.sent)

    // A session that ended, or an answer thrown away: nothing said, sign-in is shown.
    var quiet = FeedbackForm()
    quiet.text = "hello"
    quiet.wasRefused(failure(401, ServerAnswers.pleaseSignIn))
    quiet.wasRefused(StaleAnswer())
    quiet.wasRefused(CancellationError())
    #expect(quiet.error == nil)
    #expect(quiet.text == "hello")

    // A later message taken: the refusal goes.
    form.text = "and another"
    _ = form.send()
    form.wasSent()
    #expect(form.error == nil)
}
