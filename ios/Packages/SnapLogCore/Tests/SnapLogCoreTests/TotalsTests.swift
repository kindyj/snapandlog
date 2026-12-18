import SnapLogCore
import Testing

// `totals(items)` from public/app.js. No JavaScript test calls it directly, so these rows were read
// from Node 22 running the page's own function.

/// A food as the tests give it: any of its numbers may be missing.
struct Food: FoodNumbers {
    var grams: Double?
    var calories: Double?
    var proteinG: Double?
    var carbsG: Double?
    var fatG: Double?
}

private func food(_ calories: Double?, _ proteinG: Double?, _ carbsG: Double?, _ fatG: Double?) -> Food {
    Food(grams: nil, calories: calories, proteinG: proteinG, carbsG: carbsG, fatG: fatG)
}

/// `[items, totals(items)]`.
private let totalsCases: [(items: [Food], totals: Nutrients)] = [
    ([], Nutrients(calories: 0.0, proteinG: 0.0, carbsG: 0.0, fatG: 0.0)),
    ([food(100.0, 1.0, 2.0, 3.0)], Nutrients(calories: 100.0, proteinG: 1.0, carbsG: 2.0, fatG: 3.0)),
    ([food(100.5, 1.25, 2.0, 3.0), food(50.0, nil, -4.0, .nan)], Nutrients(calories: 150.5, proteinG: 1.25, carbsG: 2.0, fatG: 3.0)),
    ([food(0.1, 0.2, 0.0, 0.0), food(0.2, 0.1, 0.0, 0.0), food(0.4, 0.7, 0.0, 0.0)], Nutrients(calories: 0.7000000000000001, proteinG: 1.0, carbsG: 0.0, fatG: 0.0)),
    ([food(.infinity, -0.0, 1e+308, 0.0), food(5.0, 0.0, 1e+308, 0.0)], Nutrients(calories: 5.0, proteinG: 0.0, carbsG: .infinity, fatG: 0.0)),
    ([food(nil, nil, nil, nil)], Nutrients(calories: 0.0, proteinG: 0.0, carbsG: 0.0, fatG: 0.0)),
]

@Test func totalsAddsEachNumberThroughNumInOrder() {
    for (items, want) in totalsCases {
        #expect(Nutrients.totals(items) == want, "totals of \(items.count) foods")
    }
}
