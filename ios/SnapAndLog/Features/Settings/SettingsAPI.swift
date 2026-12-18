import SnapLogCore

extension APIClient {
    /// PUT /api/me/name (#336): changes the account's name, and gives the account as it is now.
    func rename(_ body: AccountRenameBody) async throws -> User {
        try await send(.put("/api/me/name", json: body), as: UserAnswer.self).user
    }
}
