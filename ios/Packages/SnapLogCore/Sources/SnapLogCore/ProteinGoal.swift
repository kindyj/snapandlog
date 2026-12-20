/// Settings' protein goal card (#31, C7): `proteinCard` in public/app.js, and PUT /api/protein-goal in
/// server/plan-weight-routes.js, which takes a whole number of grams from 10 to 2,000, or null for the
/// default: 1 g per pound of the goal weight, worked out by the server whenever it is asked. Today's
/// protein line shows the goal the day's answer carries (`DaySummary.proteinLine`). Tested on Linux in
/// ProteinGoalTests.swift.
public struct ProteinGoalForm: Equatable, Sendable {
    /// What the field holds: the account's own goal, or nothing for the default.
    public var value: String

    /// The card as `state.proteinForm ??= { value: u.protein_goal_g ?? "" }` starts it.
    public init(user: User) {
        value = user.proteinGoalG.map(String.init) ?? ""
    }

    /// The field's label.
    public static let label = "Daily protein goal (g)"
    /// The button.
    public static let button = "Save protein goal"
    /// The page's own check, after Safari's (`check`).
    public static let notAWholeNumber = "Give a whole number of grams from 10 to 2,000, or leave it empty to use the default."
    /// `<input type="number" min="10" max="2000" step="1">`, not `required`: Safari checks it before the
    /// page's own check runs, and an empty field passes.
    public static let field = NumberField(minimum: 10, maximum: 2000, step: 1)

    // The default is the account's as it is now, as the page draws it from `state.user` at each render:
    // a goal weight saved by the goal card above changes it at once, whatever is typed in the field.

    /// `Math.round(u.goal_weight_lb)`: the default's grams, or nil with no goal weight.
    public static func fallback(_ user: User) -> Int? {
        user.goalWeightLb.map { Int(JS.round($0)) }
    }

    /// The field's placeholder: the default's grams, or "None".
    public static func placeholder(_ user: User) -> String {
        fallback(user).map(String.init) ?? "None"
    }

    /// The line under the field. `write` writes the default's grams for people, as the page's
    /// `toLocaleString()` does; the goal weight is written as JavaScript writes a number.
    public static func line(_ user: User, _ write: (Int) -> String) -> String {
        guard let fallback = fallback(user), let goalWeightLb = user.goalWeightLb else {
            return "You have no protein goal yet. Type a number, or set a goal weight above (choose \"Worked out from my weight\") and it will be 1 g per pound of it."
        }
        return "Left empty, it is \(write(fallback)) g: 1 g of protein per pound of your goal weight (\(JS.string(goalWeightLb)) lb). It follows your goal weight when you change it."
    }

    public enum Check: Equatable, Sendable {
        /// Not sent, for this reason, said on the card: Safari's words for a number out of range or off
        /// the step, or the page's own (`notAWholeNumber`).
        case refused(String)
        /// Sent: the number, or null for an empty field.
        case send(ProteinGoalBody)
    }

    /// What Save does. Safari's check comes first (`field`), then the page's: a number Safari lets
    /// through, such as 10.00000001 (inside its allowance for the step), is not a whole number.
    public func check() -> Check {
        switch Self.field.check(value) {
        case .empty:
            return .send(ProteinGoalBody(proteinGoalG: nil))
        case .refused(let words):
            return .refused(words)
        case .send(let number):
            guard number.rounded() == number, number >= 10, number <= 2000 else { return .refused(Self.notAWholeNumber) }
            return .send(ProteinGoalBody(proteinGoalG: Int(number)))
        }
    }
}

/// The body of PUT /api/protein-goal: `{ protein_goal_g }`, null for the default.
public struct ProteinGoalBody: Encodable, Equatable, Sendable {
    public let proteinGoalG: Int?

    public init(proteinGoalG: Int?) {
        self.proteinGoalG = proteinGoalG
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        // `null`, as the page sends it, never left out: the server's schema requires the key.
        if let proteinGoalG {
            try container.encode(proteinGoalG, forKey: .proteinGoalG)
        } else {
            try container.encodeNil(forKey: .proteinGoalG)
        }
    }

    enum CodingKeys: String, CodingKey {
        case proteinGoalG = "protein_goal_g"
    }
}
