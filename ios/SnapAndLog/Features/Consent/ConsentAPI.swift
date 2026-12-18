import SnapLogCore

extension APIClient {
    /// POST /api/me/consent ("Before you go on", issue #335): the account agrees to the consent in force,
    /// and comes back with `needs_consent` false. Refused with 400 for a box not ticked, and 409 for a
    /// version that is not the one in force.
    func agreeToConsent(_ body: ConsentBody) async throws -> User {
        try await send(.post("/api/me/consent", json: body), as: UserAnswer.self).user
    }
}
