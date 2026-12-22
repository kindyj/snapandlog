import SnapLogCore

extension APIClient {
    /// A food looked up (`FoodLookup.lookUp`), a saved lookup used again (`use`), or the AI asked again
    /// (`ask`). The ones that may use an AI use wait as an AI call does, and AppModel asks for /api/me again
    /// once they are answered (`AIUse`), so the line on what is left is the server's.
    func foodLookup(_ request: APIRequest) async throws -> LookupAnswer {
        try await send(request, as: LookupAnswer.self)
    }

    /// GET /api/foods/lookups: the person's saved lookups, newest first.
    func recentLookups() async throws -> LookupsAnswer {
        try await send(.get(FoodLookup.listPath), as: LookupsAnswer.self)
    }

    /// DELETE /api/foods/lookups/<id>. One already gone (404) is removed, as on the page.
    func removeLookup(_ id: Int) async throws {
        do {
            try await send(FoodLookup.remove(id))
        } catch let error as APIError where error.status == 404 {
            return
        }
    }
}
