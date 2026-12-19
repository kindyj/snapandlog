import SnapLogCore

extension APIClient {
    /// POST /api/google/nonce: a nonce for one Sign in with Google, asked for each time Google's page is
    /// opened (#351).
    func googleNonce() async throws -> GoogleNonce {
        try await send(.post("/api/google/nonce"), as: GoogleNonce.self)
    }

    /// POST /api/me/google/nonce: a nonce for the Sign in with Google that links a Google account to the
    /// signed-in account.
    func googleLinkNonce() async throws -> GoogleNonce {
        try await send(.post("/api/me/google/nonce"), as: GoogleNonce.self)
    }

    /// POST /api/me/delete/google/nonce: a nonce for the Sign in with Google that confirms deleting the
    /// signed-in account.
    func googleDeletionNonce() async throws -> GoogleNonce {
        try await send(.post("/api/me/delete/google/nonce"), as: GoogleNonce.self)
    }

    /// POST /api/me/google: links the Google account of that sign-in, and gives the account as it is now.
    func linkGoogle(_ body: GoogleTokenBody) async throws -> User {
        try await send(.post("/api/me/google", json: body), as: UserAnswer.self).user
    }

    /// DELETE /api/me/google: unlinks the Google account, and gives the account as it is now.
    func unlinkGoogle() async throws -> User {
        try await send(.delete("/api/me/google"), as: UserAnswer.self).user
    }
}
