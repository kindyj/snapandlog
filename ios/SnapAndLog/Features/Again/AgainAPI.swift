import SnapLogCore

extension APIClient {
    /// GET /api/meals/recent (`Again.recentPath`), or a search of it (`AgainList.searchPath`): the person's
    /// latest meals, for logging one again (`openAgainList` and `search` in public/app.js).
    func recentMeals(_ path: String) async throws -> RecentMeals {
        try await send(.get(path), as: RecentMeals.self)
    }
}
