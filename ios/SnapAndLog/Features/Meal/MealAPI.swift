import SnapLogCore

extension APIClient {
    /// Saves a meal (`save` in `viewMeal`, public/app.js): PUT /api/meals/<id> for a saved one, POST
    /// /api/meals for a new one. `body` is `MealDraft.body()`.
    func saveMeal(id: Int?, _ body: MealBody) async throws -> MealSaved {
        let request: APIRequest
        if let id {
            request = try .put("/api/meals/\(id)", json: body)
        } else {
            request = try .post("/api/meals", json: body)
        }
        return try await send(request, as: MealSaved.self)
    }

    /// DELETE /api/meals/<id> (`remove` in `viewMeal`). The answer, `{ ok: true }`, says nothing more.
    func deleteMeal(id: Int) async throws {
        try await send(.delete("/api/meals/\(id)"))
    }
}
