import SnapLogCore

extension APIClient {
    /// POST /api/apple/nonce: a nonce for one Sign in with Apple, asked for each time the sheet is shown.
    func appleNonce() async throws -> AppleNonce {
        try await send(.post("/api/apple/nonce"), as: AppleNonce.self)
    }

    /// POST /api/me/delete/apple/nonce: a nonce for the Sign in with Apple that confirms deleting the
    /// signed-in account.
    func deletionNonce() async throws -> AppleNonce {
        try await send(.post("/api/me/delete/apple/nonce"), as: AppleNonce.self)
    }
}
