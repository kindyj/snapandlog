import Foundation

/// Settings' "Send feedback" card (#31, C7): `feedbackCard` in public/app.js, and POST /api/feedback in
/// server/feedback-routes.js, which keeps the message with the account's name and the time, for up to 90
/// days, for the people who run the app to read. Nobody answers, and the card says so. The server's limits (a
/// message's length, how many a day and in all) are refused in its own words, shown as any refusal is.
/// Tested on Linux in FeedbackTests.swift.
public struct FeedbackForm: Equatable, Sendable {
    /// `FEEDBACK_CHARS`, the server's `feedbackChars`: the field's `maxlength`.
    public static let maxLength = 2000

    /// What the field holds, kept to `maxLength` (`limited`).
    public var text = "" {
        didSet {
            let kept = Self.limited(text)
            if kept != text { text = kept }
        }
    }
    /// "Thank you. Your message was sent." is shown: from a message sent until the card starts again,
    /// through a later refusal too, as on the page.
    public private(set) var sent = false
    /// Said above the button: the server's refusal, or "Write a message first.".
    public private(set) var error: String?

    public init() {}

    public static let title = "Send feedback"
    public static let label = "Tell the people who make this app what to fix or add."
    public static let placeholder = "A bug, an idea, or something that annoyed you"
    /// What VoiceOver says of the field (`aria-label`).
    public static let fieldName = "Your message"
    public static let note = "We read these, but we cannot answer: the app sends no replies, by email or here, so do not wait for a reply. Do not write anything you want kept private. Your message is saved with your name and the time for up to 90 days, or until you delete your account if that is sooner (backup copies keep it for up to about 120 days more)."
    public static let thanks = "Thank you. Your message was sent."
    public static let button = "Send"
    public static let empty = "Write a message first."

    /// What the field holds, as a `<textarea maxlength="2000">` holds it: its line breaks as the page's
    /// value has them (a CR LF or a lone CR is one LF), and no more than 2,000 UTF-16 code units, which is
    /// how both the field and the server count. Text past that is cut at a whole character, as the app
    /// cuts every field it limits, so no character is ever split.
    public static func limited(_ typed: String) -> String {
        var text = typed
        if text.utf8.contains(JS.ascii("\r")) {
            text = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        }
        guard text.utf16.count > maxLength else { return text }
        var units = 0
        var end = text.startIndex
        for index in text.indices {
            let width = text[index].utf16.count
            if units + width > maxLength { break }
            units += width
            end = text.index(after: index)
        }
        return String(text[..<end])
    }

    /// Send: the body, or nil when the message is empty or only white space (`!box.value.trim()`), when
    /// "Write a message first." is said and nothing is sent.
    public mutating func send() -> FeedbackBody? {
        guard !JS.trim(text).isEmpty else {
            error = Self.empty
            return nil
        }
        return FeedbackBody(message: text)
    }

    /// The server took it: the field empties and the thanks is shown.
    public mutating func wasSent() {
        self = FeedbackForm()
        sent = true
    }

    /// The server refused it, or no answer came: its words are said, and the message is kept. Nothing
    /// for an answer thrown away or a session that ended (sign-in is shown).
    public mutating func wasRefused(_ failure: any Error) {
        guard let message = APIError.message(for: failure) else { return }
        if let refusal = failure as? APIError, refusal.kind == .notSignedIn { return }
        error = message
    }
}

/// The body of POST /api/feedback: `{ message }`, as typed.
public struct FeedbackBody: Encodable, Equatable, Sendable {
    public let message: String

    public init(message: String) {
        self.message = message
    }
}
