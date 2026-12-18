import Foundation

/// The parts of the day (issue #204), from public/app.js: `SLOTS`, `SLOT_ENDS`, `slotForTime` and
/// `groupBySlot`. An entry belongs to breakfast, lunch, dinner or snacks, chosen on the phone and
/// sent with it; the server never works it out and the AI is never told it.
public enum Slots {
    /// One part of the day: the name the server stores and the name the app shows.
    public struct Slot: Equatable, Sendable {
        public let id: String
        public let label: String
    }

    /// `SLOTS`: the four, in the order Today shows them.
    public static let all: [Slot] = [
        Slot(id: "breakfast", label: "Breakfast"),
        Slot(id: "lunch", label: "Lunch"),
        Slot(id: "dinner", label: "Dinner"),
        Slot(id: "snack", label: "Snacks"),
    ]

    /// `SLOT_ENDS`: the minute of the local day each part ends at. Before 10:30 breakfast, to 15:00
    /// lunch, to 21:00 dinner, then snack. The one place these times are.
    public static let ends: [(id: String, minute: Int)] = [
        (id: "breakfast", minute: 10 * 60 + 30),
        (id: "lunch", minute: 15 * 60),
        (id: "dinner", minute: 21 * 60),
    ]

    /// `slotForTime(date)`: the part of the day an entry made at `date` starts in, read on the clock of
    /// `timeZone`. A date JavaScript cannot hold has no hours, and so is a snack, as in the page.
    public static func slotForTime(_ date: Date, in timeZone: TimeZone = .current) -> String {
        guard let t = JSDate.timeValue(date) else { return "snack" }
        let local = t + JSDate.offset(at: t, timeZone)
        let minute = (local - JSDate.floorDiv(local, JSDate.msPerDay) * JSDate.msPerDay) / 60_000
        return ends.first(where: { minute < $0.minute })?.id ?? "snack"
    }

    /// One group on Today: its part of the day (nil for "Earlier entries"), the name shown, its
    /// entries in the order given, and their calories added up.
    public struct Group<Meal> {
        public let slot: String?
        public let label: String
        public let meals: [Meal]
        public let calories: Double
    }

    /// `groupBySlot(meals, mealCalories)`: Breakfast, Lunch, Dinner and Snacks in that order, each
    /// with its calorie total, empty ones included; then, only when there are some, "Earlier entries"
    /// for those saved with no part of the day, or one this app does not know (from a newer server:
    /// shown, never lost). Nothing is guessed from when an entry was made.
    public static func groupBySlot<Meal>(
        _ meals: [Meal], slot: (Meal) -> String?, calories mealCalories: (Meal) -> Double
    ) -> [Group<Meal>] {
        let known = Set(all.map(\.id))
        let groups = all.map { part in
            group(part.id, part.label, meals.filter { slot($0) == part.id }, mealCalories)
        }
        let earlier = group(nil, "Earlier entries", meals.filter { slot($0).map { !known.contains($0) } ?? true }, mealCalories)
        return earlier.meals.isEmpty ? groups : groups + [earlier]
    }

    private static func group<Meal>(
        _ slot: String?, _ label: String, _ own: [Meal], _ mealCalories: (Meal) -> Double
    ) -> Group<Meal> {
        Group(slot: slot, label: label, meals: own, calories: own.reduce(0) { $0 + mealCalories($1) })
    }
}

extension Slots.Group: Equatable where Meal: Equatable {}
extension Slots.Group: Sendable where Meal: Sendable {}
