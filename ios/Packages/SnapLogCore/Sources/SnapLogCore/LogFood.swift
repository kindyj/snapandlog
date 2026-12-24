import Foundation

/// What the Log screen ("Log a food") offers an account, from `viewCompose` in public/app.js and its
/// notices (issue #65): the AI's photo and words, or a notice saying why not. The server refuses
/// whatever the screen shows; this only keeps the screen from offering what will be refused.
public enum LogFood {
    /// Where the photo and words would be.
    public enum AI: Equatable, Sendable {
        /// The photo, the words, the weight and "Estimate with AI", with the line under the button: what
        /// is left, in the server's words (`aiLeftLine`), or nil when only the daily cap applies (an
        /// admin, or anyone before the free AI program starts).
        case estimate(leftLine: String?)
        /// `aiLockedNotice()`: the account needs a confirmed address or a linked Google account first.
        case needsEmail
        /// `aiOutNotice(ai)`: the account has no AI use it can make now.
        case out(AIAllowance)
    }

    /// `locked` in `viewCompose`: the locked notice comes first, then the one for no uses left.
    public static func ai(for user: User) -> AI {
        if user.aiNeedsEmail { return .needsEmail }
        if let allowance = user.ai, allowance.isOut { return .out(allowance) }
        return .estimate(leftLine: user.ai?.leftText)
    }

    /// `ready()`: there is something to send, a photo or words that are not only white space.
    public static func canEstimate(hasPhoto: Bool, words: String) -> Bool {
        hasPhoto || !JS.trim(words).isEmpty
    }

    /// A notice where the AI would be, in the page's words.
    public struct Notice: Equatable, Sendable {
        /// The bold first line.
        public let heading: String
        public let text: String
        /// The small line under it, the same under both notices.
        public let meanwhile: String
        /// True where the page offers "Go to Settings": there is a way to turn the AI on there.
        public let offersSettings: Bool
    }

    /// The page's button under the locked notice, where `offersSettings` is true.
    public static let goToSettings = "Go to Settings"

    /// The line under both notices, the website's.
    public static let meanwhile = "Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again."

    /// The day a new meal will be saved to, to be named on the screen ("Saving to Monday, December 7"),
    /// when it is not the phone's today; nil when it is.
    ///
    /// The Log screen and a new meal save to the day Today showed when "Log a food" was pressed, as
    /// `state.day` on the website. Logging from yesterday saves to yesterday, and so does a Log screen
    /// opened before midnight and used the next morning, while Today has moved on to the new day; the
    /// website does the same and says nothing. So the app says which day.
    public static func dayToName(_ day: String, today: String, in timeZone: TimeZone = .current) -> Date? {
        day == today ? nil : Days.parseDay(day, in: timeZone)
    }

    /// The locked notice for the app on this server. Its Settings links Google with the app's own switch
    /// (`Config.googleApp`); `Config.google` is the website's.
    public static func lockedNotice(_ config: Config) -> Notice {
        lockedNotice(mail: config.mail, google: config.googleApp)
    }

    /// `aiLockedNotice()`, worded for what this server can do (`GET /api/config`): confirm an address
    /// by email (`mail`), link a Google account (`google`), both, or neither.
    public static func lockedNotice(mail: Bool, google: Bool) -> Notice {
        let need = mail && google
            ? "a confirmed email address or a linked Google account"
            : mail ? "a confirmed email address" : "a linked Google account"
        let how: String? = mail && google
            ? "In Settings, add your email address and open the link we send to it, or link your Google account."
            : mail
                ? "In Settings, add your email address and open the link we send to it."
                : google ? "In Settings, link your Google account." : nil
        let text = how.map { "It needs \(need) first. \($0)" }
            ?? "It needs a confirmed email address or a linked Google account, and this server cannot confirm either yet."
        return Notice(heading: "The AI is not on for this account yet", text: text, meanwhile: meanwhile, offersSettings: how != nil)
    }

    /// `aiOutNotice(ai)`: the server's words for why no use is left, with the time they come back
    /// written by `when` in the phone's own time (`localWhen`).
    public static func outNotice(_ ai: AIAllowance, when: (Date) -> String) -> Notice {
        Notice(heading: "No AI uses left for now", text: ai.outText(when: when), meanwhile: meanwhile, offersSettings: false)
    }
}

extension AIAllowance {
    /// `aiOut(a)`: no use the account can make now, for want of uses, of budget, or while paused.
    public var isOut: Bool { left == 0 || sharedOut || paused }

    /// `renewsAt` read as a time; nil if it is not one.
    public var renewsDate: Date? { AIAllowance.time(renewsAt) }

    /// `aiOutText(a)`: `outText` with its first "{date}" replaced by `renewsAt` as `when` writes it, as
    /// `String.prototype.replace` with a text replaces the first. A time that cannot be read is put in as
    /// the server sent it.
    public func outText(when: (Date) -> String) -> String {
        guard let marker = outText.range(of: "{date}") else { return outText }
        var text = outText
        text.replaceSubrange(marker, with: renewsDate.map(when) ?? renewsAt)
        return text
    }

    /// The server's times are `toISOString()`: "2027-01-01T00:00:00.000Z". Without the fraction is read too.
    static func time(_ text: String) -> Date? {
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
        return try? Date.ISO8601FormatStyle().parse(text)
    }
}

extension FoodWeight {
    /// The line under the weight field (`shown` in `weightField`): why the text is not a weight, as an
    /// error; "= 396.89 g will be sent" when it is one in ounces or pounds; nil when the field is empty
    /// or holds grams.
    public static func fieldLine(_ value: String, unit: String) -> FieldLine? {
        switch weightInGrams(value, unit: unit) {
        case nil:
            return nil
        case .error(let why)?:
            return FieldLine(text: why, isError: true)
        case .grams(let grams)?:
            return unit == "g" ? nil : FieldLine(text: "= \(JS.string(grams)) g will be sent", isError: false)
        }
    }

    public struct FieldLine: Equatable, Sendable {
        public let text: String
        /// Shown as an error, not as a plain note.
        public let isError: Bool

        public init(text: String, isError: Bool) {
            self.text = text
            self.isError = isError
        }
    }

    /// The key the page keeps the unit under in localStorage, and the app in UserDefaults.
    public static let unitKey = "weightUnit"

    /// `savedWeightUnit()`: the unit this device used last, or "g" when none was kept or it is not one
    /// of `units`.
    public static func savedUnit(_ kept: String?) -> String {
        guard let kept, units.contains(where: { $0.id == kept }) else { return "g" }
        return kept
    }
}
