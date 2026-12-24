import Foundation

/// The answer of GET /api/usage (server/ai-routes.js): the account's AI calls this UTC month and what
/// they cost. The card reads only these; `recent`, the last calls one by one, the page does not show.
public struct AIUsage: Decodable, Equatable, Sendable {
    /// "2026-12".
    public let month: String
    /// The calls this month, priced or not.
    public let estimates: Int
    /// What the priced ones cost, in US dollars.
    public let costUsd: Double
    /// The calls made with a model the server has no price for, left out of `costUsd`.
    public let unpriced: Int

    public init(month: String, estimates: Int, costUsd: Double, unpriced: Int) {
        self.month = month
        self.estimates = estimates
        self.costUsd = costUsd
        self.unpriced = unpriced
    }

    enum CodingKeys: String, CodingKey {
        case month, estimates, unpriced
        case costUsd = "cost_usd"
    }
}

/// Settings' AI card (#31, C7), as `viewSettings` in public/app.js draws it for anyone who is not an
/// admin: how many AI estimates this month and what they cost (GET /api/usage, asked for each time
/// Settings is opened), then, for an account in the free AI program (`User.ai`), the server's heading,
/// what is left or when more come, and the server's line for the account. Tested on Linux in
/// AIUsageTests.swift.
public enum AIUsageCard {
    public static let title = "AI estimates this month"

    /// "None yet.", or "3 estimates, about $0.05 ($0.018 each on average)".
    public static func estimates(_ usage: AIUsage) -> String {
        let n = usage.estimates
        guard n != 0 else { return "None yet." }
        let cost = usage.costUsd
        return "\(n) \(n == 1 ? "estimate" : "estimates"), about $\(JS.toFixed(cost, 2)) ($\(JS.toFixed(cost / Double(n), 3)) each on average)"
    }

    /// The small line under it while some calls have no price, or nil.
    public static func unpriced(_ usage: AIUsage) -> String? {
        usage.unpriced > 0 ? "\(usage.unpriced) of them used a model with no known price and are not in the total." : nil
    }

    /// Under the allowance's heading: what is left (`aiLeftText`), or, once none can be used now, when
    /// more come (`aiOutText`), its time written by `when` in the phone's own time.
    public static func allowance(_ ai: AIAllowance, when: (Date) -> String) -> String {
        ai.isOut ? ai.outText(when: when) : ai.leftText
    }

    /// `aiNoteText(note)`: the server's line with its first "{date}" replaced by `at` as `when` writes
    /// it, as `String.prototype.replace` with a text replaces the first. A time that cannot be read is
    /// put in as the server sent it, as `AIAllowance.outText` does.
    public static func note(_ note: AIAllowance.Note, when: (Date) -> String) -> String {
        guard let marker = note.text.range(of: "{date}") else { return note.text }
        var text = note.text
        text.replaceSubrange(marker, with: AIAllowance.time(note.at).map(when) ?? note.at)
        return text
    }
}
