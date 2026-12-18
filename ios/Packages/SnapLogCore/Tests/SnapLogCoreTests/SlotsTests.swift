import Foundation
import SnapLogCore
import Testing

// The parts of the day (issue #204). The rows are test/slots.test.js's, in its order: "the default
// part of the day comes from the local clock, at the boundaries", then "Today's groups are in order
// with totals, empty ones kept, and Earlier entries only when there are some".

/// `[hour, minute, slotForTime(at(hour, minute))]`, on the phone's own clock.
private let slotForTimeCases: [(hour: Int, minute: Int, slot: String)] = [
    (0, 0, "breakfast"), (5, 0, "breakfast"), (10, 29, "breakfast"), (10, 30, "lunch"), (12, 0, "lunch"), (14, 59, "lunch"),
    (15, 0, "dinner"), (18, 30, "dinner"), (20, 59, "dinner"), (21, 0, "snack"), (23, 59, "snack"),
]

/// A meal as the JavaScript test gives one: `kcal` stands for what `mealCalories` works out.
private struct Meal: Equatable {
    let id: Int
    var slot: String?
    let kcal: Double
}

/// The meals of the second JavaScript test; id 5 has no slot at all, id 7 one from a newer server.
private let meals: [Meal] = [
    Meal(id: 1, slot: "snack", kcal: 100), Meal(id: 2, slot: "breakfast", kcal: 300), Meal(id: 3, slot: "snack", kcal: 50),
    Meal(id: 4, slot: nil, kcal: 700), Meal(id: 5, kcal: 20), Meal(id: 6, slot: "dinner", kcal: 600),
    Meal(id: 7, slot: "from-a-newer-server", kcal: 5),
]

/// `[label, calories, the ids in it]` for each group of `groupBySlot(meals, kcal)`.
private let groupedMeals: [(label: String, calories: Double, ids: [Int])] = [
    ("Breakfast", 300, [2]), ("Lunch", 0, []), ("Dinner", 600, [6]), ("Snacks", 150, [1, 3]), ("Earlier entries", 725, [4, 5, 7]),
]

/// The groups of no meals: `[slot, label, calories, how many]`.
private let emptyGroups: [(slot: String?, label: String, calories: Double, count: Int)] = [
    ("breakfast", "Breakfast", 0, 0), ("lunch", "Lunch", 0, 0), ("dinner", "Dinner", 0, 0), ("snack", "Snacks", 0, 0),
]

/// A moment at this hour and minute on 2026-12-02, on the clock of `zone`, as `new Date(2026, 11, 2, h, m)`.
private func at(_ hour: Int, _ minute: Int, in zone: TimeZone) throws -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: hour, minute: minute)))
}

@Test(arguments: ["UTC", "America/New_York", "Asia/Kolkata", "Pacific/Apia"])
func theDefaultPartOfTheDayComesFromTheLocalClockAtTheBoundaries(zoneName: String) throws {
    let zone = try #require(TimeZone(identifier: zoneName))
    #expect(Slots.ends.map(\.id) == ["breakfast", "lunch", "dinner"], "the times are in one place")
    for (hour, minute, want) in slotForTimeCases {
        let date = try at(hour, minute, in: zone)
        #expect(Slots.slotForTime(date, in: zone) == want, "\(hour):\(minute) in \(zoneName)")
    }
    #expect(Slots.all.allSatisfy { ["breakfast", "lunch", "dinner", "snack"].contains($0.id) })
}

@Test func aDateJavaScriptCannotHoldIsASnack() {
    #expect(Slots.slotForTime(Date(timeIntervalSince1970: 9e12), in: TimeZone(secondsFromGMT: 0)!) == "snack")
}

@Test func todaysGroupsAreInOrderWithTotalsEmptyOnesKeptAndEarlierEntriesOnlyWhenThereAreSome() {
    let kcal: (Meal) -> Double = { $0.kcal }
    let empty = Slots.groupBySlot([Meal](), slot: \.slot, calories: kcal)
    #expect(empty.map(\.slot) == emptyGroups.map(\.slot))
    #expect(empty.map(\.label) == emptyGroups.map(\.label))
    #expect(empty.map(\.calories) == emptyGroups.map(\.calories))
    #expect(empty.map(\.meals.count) == emptyGroups.map(\.count))

    let groups = Slots.groupBySlot(meals, slot: \.slot, calories: kcal)
    #expect(groups.map(\.label) == groupedMeals.map(\.label))
    #expect(groups.map(\.calories) == groupedMeals.map(\.calories))
    #expect(groups.map { $0.meals.map(\.id) } == groupedMeals.map(\.ids))
    #expect(groups.last?.slot == nil)
    #expect(groups.reduce(0) { $0 + $1.calories } == meals.reduce(0) { $0 + $1.kcal }, "nothing is lost or counted twice")
    #expect(groups.reduce(0) { $0 + $1.meals.count } == meals.count)
    let oneLunch = Slots.groupBySlot([Meal(id: 1, slot: "lunch", kcal: 1)], slot: \.slot, calories: kcal)
    #expect(!oneLunch.contains { $0.label == "Earlier entries" })
}
